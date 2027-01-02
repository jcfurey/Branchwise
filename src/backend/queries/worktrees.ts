import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { join, relative } from "node:path";

import type { GitClient } from "@/backend/gitClient";
import type { WorktreeChange, WorktreeDetails } from "@/backend/types";
import { commonDirectory, gitDirectory, readOptional } from "@/backend/utils/gitDirectory";
import { gitVersionAtLeast } from "@/backend/utils/gitVersion";
import { evalPromises } from "@/backend/utils/promise";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { readDirectory, readGitCode, readGitWithTimeout } from "@/backend/utils/runGit";

/** At most this many worktrees are checked for changes; the rest are reported unchecked. */
export const WORKTREE_CHECK_LIMIT = 20;
/** How many worktrees are checked at once. */
const PARALLEL_CHECKS = 4;
/** How long one worktree may take, in milliseconds, before it counts as unchecked. */
export const WORKTREE_CHECK_TIMEOUT = 3000;

/**
 * Whether `folder` is there, or `null` when the file system has not answered within `timeout`,
 * as a network drive that is not responding may not. The question cannot be withdrawn, so a
 * late answer is dropped.
 */
async function folderExists(folder: string, timeout: number): Promise<boolean | null> {
  const { promise: late, resolve } = Promise.withResolvers<null>();
  const timer = setTimeout(() => resolve(null), timeout);
  try {
    return await Promise.race([
      stat(folder).then(
        (entry) => entry.isDirectory(),
        () => false
      ),
      late
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Whether the worktree at `folder` has uncommitted changes to tracked files. Untracked files are
 * left out, which spares Git the walk through every folder that dominates `git status` in a
 * large tree. Like every read, it runs with `--no-optional-locks`, so Git does not write the
 * refreshed index back.
 */
async function hasChanges(git: GitClient, folder: string, timeout: number) {
  try {
    const output = await readGitWithTimeout(
      git,
      ["status", "--porcelain=v1", "-z", "--untracked-files=no"],
      folder,
      timeout
    );
    return output === null ? null : output.stdout !== "";
  } catch {
    // Cancelling the read stops everything; a worktree Git cannot read is only left unchecked.
    git.signal?.throwIfAborted();
    return null;
  }
}

/**
 * Whether each worktree other than the one `git` runs in has uncommitted changes. A worktree
 * whose folder is gone is reported missing and never visited, a bare repository has no work tree
 * to check, and only the first `limit` worktrees that are there are checked, a few at a time,
 * each for at most `timeout` milliseconds in all; the rest are reported unchecked. Nothing on
 * disk changes.
 */
export async function loadWorktreeChanges(
  git: GitClient,
  limit = WORKTREE_CHECK_LIMIT,
  timeout = WORKTREE_CHECK_TIMEOUT
): Promise<WorktreeChange[]> {
  const [worktrees, shown] = await Promise.all([loadWorktrees(git), readDirectory(git)]);
  const current = normalizeRepoPath(shown);
  const others = worktrees.filter((worktree) => !worktree.bare && worktree.path !== current);
  let checked = 0;
  return evalPromises(others, PARALLEL_CHECKS, async (worktree: WorktreeDetails) => {
    const { path: folder } = worktree;
    const started = Date.now();
    const exists = worktree.prunable ? false : await folderExists(folder, timeout);
    if (exists === false) {
      return { path: folder, state: "missing" as const };
    }
    if (exists === null || checked >= limit) {
      return { path: folder, state: "unchecked" as const };
    }
    checked++;
    const changed = await hasChanges(git, folder, Math.max(timeout - (Date.now() - started), 1));
    return { path: folder, state: changed === null ? "unchecked" : changed ? "dirty" : "clean" };
  });
}

/** Where Git notes, in a worktree's Git directory, the branches a stopped operation still needs. */
const HELD_BRANCH_FILES = [
  "rebase-merge/head-name",
  "rebase-apply/head-name",
  // The branches that a rebase with `--update-refs` moves along, each with two commits.
  "rebase-merge/update-refs",
  "BISECT_START"
];

/** The branches that a rebase or bisect stopped in the worktree of `directory` still needs. */
async function heldIn(directory: string) {
  const contents = await Promise.all(
    HELD_BRANCH_FILES.map((file) => readOptional(join(directory, file)))
  );
  return contents
    .flatMap((text) => text?.split("\n") ?? [])
    .map((line) => line.replace(/^refs\/heads\//, ""))
    .filter(Boolean);
}

/**
 * The branches that a rebase or bisect stopped partway will move or return to, in the client's
 * own worktree and in the others. Meanwhile such a worktree has a detached HEAD, so
 * `loadWorktrees` does not name its branch. `git branch` refuses to delete or move these, but
 * `git update-ref` does not, and the operation could then neither finish nor be aborted. Commit
 * IDs may be among the names: a bisect started on a detached HEAD notes one.
 */
export async function loadHeldBranches(
  git: GitClient
): Promise<{ here: string[]; elsewhere: string[] }> {
  const directory = await gitDirectory(git);
  const common = await commonDirectory(directory);
  const linked = await readdir(join(common, "worktrees"), { withFileTypes: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return [];
      }
      throw error;
    }
  );
  const others = [
    common,
    ...linked
      .filter((entry) => entry.isDirectory())
      .map((entry) => join(common, "worktrees", entry.name))
  ].filter((other) => relative(other, directory) !== "");
  const [here, elsewhere] = await Promise.all([heldIn(directory), Promise.all(others.map(heldIn))]);
  return { here, elsewhere: elsewhere.flat() };
}

/**
 * The folder of the main worktree that Git lists as `listed`. Git goes by where the repository's
 * Git directory is, so for a submodule, whose Git directory lies inside the superproject's, it
 * names that directory instead of the folder. A Git directory that does not say where its work
 * tree is, as one made with `--separate-git-dir`, stays as listed unless the client works there.
 */
async function mainWorktree(git: GitClient, listed: string) {
  const hasGitEntry = await stat(path.join(listed, ".git")).then(
    () => true,
    () => false
  );
  if (hasGitEntry) {
    return listed;
  }
  try {
    const root =
      normalizeRepoPath(await gitDirectory(git)) === listed
        ? await git.raw(["rev-parse", "--show-toplevel"])
        : // Run there, Git answers with that folder itself when it knows of no other.
          (
            await readGitCode(git, ["--git-dir=.", "rev-parse", "--show-toplevel"], [0], {
              cwd: listed
            })
          ).stdout;
    return normalizeRepoPath(root.replace(/\n$/, "")) || listed;
  } catch {
    return listed;
  }
}

/**
 * The repository's worktrees, the main one first. Git 2.36 and later end each field with NUL, so
 * that a folder may have any name. Older Git has only lines, which serve every folder but one
 * with a line break in its name; without them the repository's state could not be read at all.
 */
export async function loadWorktrees(git: GitClient): Promise<WorktreeDetails[]> {
  const nul = await gitVersionAtLeast(git, 2, 36);
  const text = await git.raw(["worktree", "list", "--porcelain", ...(nul ? ["-z"] : [])]);
  const end = nul ? "\0" : "\n";
  const worktrees = text
    .split(end + end)
    .filter((record) => record.trim() !== "")
    .map((record) => {
      const fields = new Map(
        record.split(end).map((line) => {
          const separator = line.indexOf(" ");
          return separator < 0 ? [line, ""] : [line.slice(0, separator), line.slice(separator + 1)];
        })
      );
      return {
        path: normalizeRepoPath(fields.get("worktree") ?? ""),
        head: fields.get("HEAD") ?? "",
        branch: (fields.get("branch") ?? "").replace(/^refs\/heads\//, ""),
        bare: fields.has("bare"),
        locked: fields.has("locked"),
        prunable: fields.has("prunable")
      };
    });
  const [main] = worktrees;
  if (main !== undefined && !main.bare) {
    main.path = await mainWorktree(git, main.path);
  }
  return worktrees;
}
