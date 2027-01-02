import * as l10n from "@vscode/l10n";

import type { GitClient } from "@/backend/gitClient";
import { loadEditPlan } from "@/backend/queries/editCommit";
import type { SplitFile, SplitHunk, SplitPlan } from "@/backend/types";
import {
  changedInPlace,
  type ChangedFile,
  type FilePatch,
  loadFilePatches,
  parseFilePatch,
  parseRawDiff,
  type PatchHunk
} from "@/backend/utils/filePatches";
import { readGitWithInput } from "@/backend/utils/runGit";
import { resolveCommit } from "@/backend/utils/validation";

/** The most lines of a hunk that a split plan carries for the dialog to show. */
export const SPLIT_PREVIEW_LINES = 40;

/** A hunk as the dialog shows it, with what a patch of it needs. */
export type SplitSourceHunk = SplitHunk & PatchHunk;
/** A file with what building the parts needs: the patch too, for a file split by hunk. */
export type SplitSource = { entry: ChangedFile; patch: FilePatch<SplitSourceHunk> | null };
export type SplitAnalysis = {
  plan: SplitPlan;
  /** The target's parent, or null for the first commit. */
  parent: string | null;
  /** The target's tree, which the last part must rebuild exactly. */
  tree: string;
  sources: SplitSource[];
};

/** The files `target` changes from `base`, renames included, with their modes and blobs. */
async function loadEntries(git: GitClient, base: string, target: string) {
  return parseRawDiff(
    await git.raw([
      "diff-tree",
      "-r",
      "-z",
      "-M",
      "--no-abbrev",
      "--ignore-submodules=none",
      base,
      target,
      "--"
    ])
  );
}

/** `hunk` with the first of its lines, for the dialog. */
function shownHunk(hunk: PatchHunk): SplitSourceHunk {
  // The marker for a missing final newline belongs to the patch, not to what the dialog shows.
  const shown = hunk.body.filter((line) => line[0] !== 0x5c);
  const lines = shown.slice(0, SPLIT_PREVIEW_LINES).map((line) => line.toString("utf8"));
  return { ...hunk, lines, hidden: shown.length - lines.length };
}

/** How the dialog names a change: copies are not detected, and a type change is a change. */
function statusOf(entry: ChangedFile): SplitFile["status"] {
  return entry.status === "A" || entry.status === "D" || entry.status === "R" ? entry.status : "M";
}

function publicHunk({ oldStart, oldLines, newStart, newLines, lines, hidden }: SplitHunk) {
  return { oldStart, oldLines, newStart, newLines, lines, hidden };
}

/**
 * Find a commit of the checked-out branch that can be split, the files it changes and, for a
 * text file changed in place, its hunks. The parts are built from the target's parent, or from
 * the empty tree for the first commit, and the later commits are rebuilt on the last part
 * without a rebase, so an older first commit qualifies too. Reads only: nothing on disk changes.
 */
export async function analyzeSplit(git: GitClient, target: string): Promise<SplitAnalysis> {
  const hash = await resolveCommit(git, target);
  const parents = (await git.raw(["rev-list", "--parents", "-n", "1", hash, "--"]))
    .trim()
    .split(" ")
    .slice(1);
  if (parents.length > 1) {
    throw new Error(l10n.t("A merge commit cannot be split."));
  }
  const plan = await loadEditPlan(git, hash, true);
  const parent = parents[0] ?? null;
  // The empty tree, which Git knows without storing it, stands in for the first commit's parent.
  const base =
    parent ?? (await readGitWithInput(git, ["hash-object", "-t", "tree", "--stdin"], "")).trim();
  const [tree, entries] = await Promise.all([
    git.raw(["rev-parse", "--verify", `${plan.target}^{tree}`]),
    loadEntries(git, base, plan.target)
  ]);
  const patches = await loadFilePatches(git, entries, ["diff-tree"], [base, plan.target]);
  const sources = entries.map((entry): SplitSource => {
    const patch = changedInPlace(entry) ? parseFilePatch(patches.get(entry)!) : null;
    // A single hunk goes whole: there is nothing to choose between.
    return patch === null || patch.hunks.length < 2
      ? { entry, patch: null }
      : { entry, patch: { header: patch.header, hunks: patch.hunks.map(shownHunk) } };
  });
  const changes = sources.reduce((sum, source) => sum + (source.patch?.hunks.length ?? 1), 0);
  if (changes < 2) {
    throw new Error(l10n.t("This commit has only one change, so there is nothing to split."));
  }
  return {
    plan: {
      ...plan,
      files: sources.map(({ entry, patch }) => ({
        path: entry.path,
        from: entry.from,
        status: statusOf(entry),
        hunks: patch?.hunks.map(publicHunk) ?? null
      }))
    },
    parent,
    tree: tree.trim(),
    sources
  };
}

/** The files and hunks of a commit to split, for the dialog. Reads only. */
export async function loadSplitPlan(git: GitClient, target: string): Promise<SplitPlan> {
  return (await analyzeSplit(git, target)).plan;
}
