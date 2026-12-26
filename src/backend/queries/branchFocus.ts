import type { SimpleGit } from "simple-git";

import { gitFolderOf, gitProcessOf } from "@/backend/gitClient";
import { branchListRef } from "@/backend/utils/refs";
import { readGitWithInput } from "@/backend/utils/runGit";

/** A history of up to this many commits is read whole. */
export const WHOLE_HISTORY_LIMIT = 5000;

/** Commits named in one command at most: Windows allows 32,767 characters, an ID up to 64. */
const NAMED_LIMIT = 400;

/** A full SHA-1 or SHA-256 object ID. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const lines = (output: string) => output.split("\n").filter(Boolean);

/**
 * The commits of `rows` in the history of `tip`, without walking to the start of it. A commit Git
 * lists as reachable from the rows but not from `tip` is outside. Git skips rows it does not
 * have, so those are left out first. Git walks by commit date here, as for ahead and behind
 * counts: an ancestor can be missed only behind several commits that are dated before it and are
 * not rows themselves.
 */
async function rowsInside(git: SimpleGit, tip: string, rows: string[]) {
  const folder = gitFolderOf(git);
  const list = async (args: string[], input: string[]) =>
    new Set(
      lines(
        await readGitWithInput(
          git,
          ["rev-list", ...args, "--ignore-missing", "--stdin"],
          input.join("\n") + "\n",
          folder === undefined ? {} : { cwd: folder }
        )
      )
    );
  const [known, outside] = await Promise.all([
    list(["--no-walk=unsorted"], rows),
    list([], [...rows, `^${tip}`])
  ]);
  return rows.filter((hash) => known.has(hash) && !outside.has(hash));
}

/** The first-parent line of `tip`, down to a commit that all of `inside` descend from. */
async function firstParentLine(git: SimpleGit, tip: string, inside: string[]) {
  const base =
    inside.length <= NAMED_LIMIT
      ? (await git.raw(["merge-base", "--octopus", ...inside]).catch(() => "")).trim()
      : "";
  const end = base === "" ? [] : [`^${base}^@`];
  return lines(await git.raw(["rev-list", "--first-parent", tip, ...end, "--"]));
}

/**
 * Classify the requested commits against real ancestry, including parents outside the page.
 * With `tag`, `branch` is a tag's name, and the history is that of the commit the tag names.
 */
export async function loadBranchFocus(
  git: SimpleGit,
  branch: string,
  hashes: string[],
  tag = false
) {
  // Exact ref lookup also rejects revision expressions such as main~1.
  const ref = tag ? `refs/tags/${branch}` : branchListRef(branch);
  const target = (await git.raw(["show-ref", "--verify", "--hash", ref])).trim();
  // An annotated tag names a tag object; its history is that of the commit it points to.
  const tip = tag
    ? (await git.raw(["rev-parse", "--verify", `${target}^{commit}`])).trim()
    : target;
  // One past the limit tells a history at the limit from a longer one.
  const count = `--max-count=${WHOLE_HISTORY_LIMIT + 1}`;
  let [line, ancestors] = await Promise.all([
    git.raw(["rev-list", count, "--first-parent", tip, "--"]).then(lines),
    git.raw(["rev-list", count, tip, "--"]).then(lines)
  ]);
  if (ancestors.length > WHOLE_HISTORY_LIMIT) {
    // The page also has rows that are no commit, such as the uncommitted changes.
    const rows = [...new Set(hashes)].filter((hash) => OBJECT_ID.test(hash));
    ancestors = rows.length > 0 ? await rowsInside(git, tip, rows) : [];
    // Reading what was asked for on standard input does not stop when the request is cancelled.
    gitProcessOf(git)?.abort?.throwIfAborted();
    line = ancestors.length > 0 ? await firstParentLine(git, tip, ancestors) : [];
  }
  const wanted = new Set(hashes);
  const direct = line.filter((hash) => wanted.has(hash));
  const directSet = new Set(direct);
  const merged = ancestors.filter((hash) => wanted.has(hash) && !directSet.has(hash));
  return { tip, direct, merged };
}
