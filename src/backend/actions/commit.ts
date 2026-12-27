import { lstat } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { createGit, gitProcessOf } from "@/backend/gitClient";
import type { ActionPayload, GitResetMode } from "@/backend/types";
import { abbrevCommit } from "@/backend/utils/string";
import {
  protectFromChanges,
  protectSubmodules,
  refuseRepositories,
  untrackedInTheWay
} from "@/backend/utils/untracked";
import { resolveCommit } from "@/backend/utils/validation";

const RESET_MODES: ReadonlySet<string> = new Set<GitResetMode>(["soft", "mixed", "hard"]);

/**
 * Refuse anything but a commit ID, full or abbreviated to Git's minimum of four digits, so that
 * Git cannot read the value as a branch, a path or an option.
 */
function requireCommitId(commitHash: string) {
  if (!/^[0-9a-f]{4,64}$/i.test(commitHash)) {
    throw new Error(l10n.t("Choose a valid commit."));
  }
}

/** `-m <parent>` for a merge commit's 1-based parent, or nothing for 0. */
function mainlineArgs(parentIndex: number) {
  if (!Number.isSafeInteger(parentIndex) || parentIndex < 0) {
    throw new Error(l10n.t("Choose a valid mainline parent for the selected merge commits."));
  }
  return parentIndex === 0 ? [] : ["-m", String(parentIndex)];
}

/** Refuse a cherry-pick or revert that would write over local files. */
async function protectFromPick(
  git: SimpleGit,
  { commitHash, parentIndex }: ActionPayload<"cherrypickCommit">,
  how: "apply" | "revert"
) {
  const commit = await resolveCommit(git, commitHash);
  const change: [string, string?] =
    parentIndex === 0 ? [commit] : [commit, await resolveCommit(git, `${commit}^${parentIndex}`)];
  await protectFromChanges(git, [change], how);
}

export async function checkoutCommit(git: SimpleGit, input: ActionPayload<"checkoutCommit">) {
  requireCommitId(input.commitHash);
  await protectSubmodules(git, input.commitHash);
  await git.raw([
    "checkout",
    "--no-overwrite-ignore",
    "--detach",
    "--no-guess",
    input.commitHash,
    "--"
  ]);
}

export async function cherrypickCommit(git: SimpleGit, input: ActionPayload<"cherrypickCommit">) {
  requireCommitId(input.commitHash);
  const mainline = mainlineArgs(input.parentIndex);
  await protectFromPick(git, input, "apply");
  await git.raw(["cherry-pick", ...mainline, input.commitHash]);
}

export async function revertCommit(git: SimpleGit, input: ActionPayload<"revertCommit">) {
  requireCommitId(input.commitHash);
  const mainline = mainlineArgs(input.parentIndex);
  await protectFromPick(git, input, "revert");
  const head = async () => (await git.raw(["rev-parse", "--verify", "HEAD"])).trim();
  const before = await head();
  // Nobody could answer an editor here, so Git's message is used as is.
  await git.raw(["revert", "--no-edit", ...mainline, input.commitHash]);
  // A revert that would change nothing commits nothing. Git says so on its standard output
  // alone and exits with status 1, which reads as success here; the unmoved HEAD tells.
  if ((await head()) === before) {
    throw new Error(
      l10n.t(
        "There is nothing to revert: the current branch no longer has the changes of commit {0}.",
        abbrevCommit(input.commitHash)
      )
    );
  }
}

/** How many files in the way of a hard reset its refusal names. */
const NAMED_FILES = 5;

/**
 * What a hard reset to `target` that goes into the submodules would throw away there: the
 * submodules with modified files, and untracked files in the way of the commit a submodule
 * moves to, all as paths from this repository's root.
 */
async function workInSubmodules(git: SimpleGit, target: string): Promise<string[]> {
  const [status, moves] = await Promise.all([
    git.raw([
      "status",
      "--porcelain=v2",
      "-z",
      "--no-renames",
      "--untracked-files=no",
      "--ignore-submodules=none"
    ]),
    git.raw([
      "diff",
      "--raw",
      "--no-abbrev",
      "--no-renames",
      "--ignore-submodules=dirty",
      "-z",
      target,
      "--"
    ])
  ]);
  // In a submodule's entry, `S` stands before three letters or dots, of which `M` tells of
  // modified files, those in its own submodules included.
  const work = status.split("\0").flatMap((entry) => {
    const file = /^(?:1 .. S.M. (?:\S+ ){5}|u .. S.M. (?:\S+ ){7})(.*)$/s.exec(entry)?.[1];
    return file === undefined ? [] : [file];
  });
  const root = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const fields = moves.split("\0");
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const [from, , commit] = fields[index]!.split(" ");
    const submodule = fields[index + 1]!;
    const folder = path.join(root, submodule);
    // Git leaves a submodule that is not checked out alone.
    if (
      from === ":160000" &&
      // eslint-disable-next-line no-await-in-loop
      (await lstat(path.join(folder, ".git")).then(
        () => true,
        () => false
      ))
    ) {
      const child = createGit(folder, gitProcessOf(git)?.gitPath ?? "git");
      // eslint-disable-next-line no-await-in-loop
      const inside = await Promise.all([
        untrackedInTheWay(child, commit!, NAMED_FILES + 1),
        workInSubmodules(child, commit!)
      ]);
      work.push(...inside.flat().map((file) => `${submodule}/${file}`));
    }
  }
  return work;
}

/** `files` as a refusal names them. */
const named = (files: string[]) =>
  files.slice(0, NAMED_FILES).join(", ") + (files.length > NAMED_FILES ? ", …" : "");

/**
 * Refuse a hard reset to `commitHash` while untracked files stand where it would write the
 * commit's files. Git replaces them without asking, and unlike changes to tracked files, which
 * the Safety Net keeps, they were never in a commit or a stash. With `submodule.recurse` set,
 * the reset goes into the submodules as well, and the backup, like any stash, holds nothing of
 * theirs, so work there is refused too.
 */
export async function requireNothingInTheWay(git: SimpleGit, commitHash: string) {
  requireCommitId(commitHash);
  const files = await untrackedInTheWay(git, commitHash, NAMED_FILES + 1);
  if (files.length > 0) {
    refuseRepositories(files);
    throw new Error(
      l10n.t(
        "A hard reset to this commit would overwrite untracked files, which nothing could bring back: {0}. Move, commit or delete them first.",
        named(files)
      )
    );
  }
  const recurse = await git
    .raw(["config", "--type=bool", "--get", "submodule.recurse"])
    .catch(() => "");
  const work = recurse.trim() === "true" ? await workInSubmodules(git, commitHash) : [];
  if (work.length > 0) {
    throw new Error(
      l10n.t(
        "With submodule.recurse set, a hard reset would also discard work in submodules, which nothing could bring back: {0}. Commit, stash or move it there first.",
        named(work)
      )
    );
  }
}

export async function resetToCommit(git: SimpleGit, input: ActionPayload<"resetToCommit">) {
  requireCommitId(input.commitHash);
  if (!RESET_MODES.has(input.resetMode)) {
    throw new Error(l10n.t("Choose a soft, mixed or hard reset."));
  }
  if (input.resetMode === "hard") {
    await requireNothingInTheWay(git, input.commitHash);
  }
  // `--` makes Git read the commit as a revision, never as a path to reset.
  await git.raw(["reset", `--${input.resetMode}`, input.commitHash, "--"]);
}
