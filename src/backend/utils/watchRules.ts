import { realpath } from "node:fs/promises";
import path from "node:path";

import type { GitClient } from "@/backend/gitClient";

// Which files of a repository change what the graph shows.

/** Decides whether a file, given relative to a watched directory with `/` separators, counts. */
export type Rule = (relative: string) => boolean;

const below = (relative: string, dir: string) => relative === dir || relative.startsWith(`${dir}/`);

/**
 * The work tree counts except for its own `.git` entry, which the Git directory rules cover.
 * Lock files count here: `yarn.lock` or `Cargo.lock` are the user's files, not Git's.
 */
export const workTreeRule: Rule = (relative) => !below(relative, ".git");

/**
 * What each worktree keeps for itself: the checked-out commit, the index, its own settings and
 * operations in progress, such as a merge, a rebase, a cherry-pick sequence or a bisection.
 */
const WORKTREE_STATE =
  /^(?:HEAD|index|config\.worktree|MERGE_HEAD|CHERRY_PICK_HEAD|REVERT_HEAD|BISECT_[A-Z_]+)$|^(?:rebase-merge|rebase-apply|sequencer)(?:\/|$)/;
/**
 * What all worktrees share: branches and tags, remote and upstream settings, shallow history,
 * grafts, and the attributes a repository keeps to itself, whose merge drivers decide what
 * conflicts. Where refs are kept as reftables, `reftable/tables.list` is replaced each time one
 * changes.
 */
const SHARED_STATE =
  /^(?:config|packed-refs|shallow|info\/(?:attributes|grafts)|reftable\/tables\.list)$|^refs(?:\/|$)/;
/** Refs a linked worktree keeps in its own directory, such as `refs/bisect/…`. */
const WORKTREE_REFS = /^refs(?:\/|$)|^reftable\/tables\.list$/;
/**
 * What the graph shows of the other worktrees: which there are, what each has checked out, and
 * whether it is locked. A folder that is deleted is reported without its contents, and Git
 * deletes `worktrees` itself with the last of them.
 */
const OTHER_WORKTREES =
  /^worktrees(?:\/[^/]+(?:\/(?:HEAD|gitdir|locked|reftable\/tables\.list))?)?$/;
/** What the main worktree has checked out, in the directory a linked worktree shares with it. */
const MAIN_WORKTREE = /^HEAD$/;
/** What a submodule has checked out, which the Workspace pane compares with what is recorded. */
const SUBMODULES = /^modules\/.+\/(?:HEAD|packed-refs|refs\/heads\/.+|reftable\/tables\.list)$/;

/**
 * Git writes `<name>.lock` and renames it over `<name>`, so in a Git directory only the rename
 * changes anything.
 */
export const isGitLock = (relative: string) => relative.endsWith(".lock");

/** A rule for a Git directory: a file counts when one of `patterns` names it. */
const gitDirRule =
  (...patterns: RegExp[]): Rule =>
  (relative) =>
    !isGitLock(relative) && patterns.some((pattern) => pattern.test(relative));

export const ownGitDirRule = gitDirRule(WORKTREE_STATE, SHARED_STATE, OTHER_WORKTREES, SUBMODULES);
export const linkedGitDirRule = gitDirRule(WORKTREE_STATE, WORKTREE_REFS, SUBMODULES);
export const commonDirRule = gitDirRule(SHARED_STATE, OTHER_WORKTREES, MAIN_WORKTREE);

/** `file` relative to `base` with `/` separators, or undefined when it is not inside `base`. */
export function relativePath(base: string, file: string): string | undefined {
  const relative = path.relative(base, file).split(path.sep).join("/");
  return relative === ".." || relative.startsWith("../") || path.isAbsolute(relative)
    ? undefined
    : relative;
}

export function counts(rule: Rule, base: string, file: string): boolean {
  const relative = relativePath(base, file);
  return relative !== undefined && rule(relative);
}

/**
 * The repository's Git directory and common directory as real paths, and the real path of `repo`
 * itself. They differ only in a linked worktree, where the common directory is the main
 * repository's. Git prints the common directory relative to `repo` when it is inside it.
 */
export async function findGitDirs(git: GitClient) {
  const repo = git.folder;
  const resolve = async (option: string) =>
    realpath(path.resolve(repo, (await git.raw(["rev-parse", option])).replace(/\n$/, "")));
  const [gitDir, commonDir, workTree] = await Promise.all([
    resolve("--absolute-git-dir"),
    resolve("--git-common-dir"),
    realpath(repo)
  ]);
  return { gitDir, commonDir, workTree };
}
