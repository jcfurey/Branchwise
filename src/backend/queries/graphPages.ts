import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";

import type { SimpleGit } from "simple-git";

import { gitFolderOf, gitProcessOf } from "@/backend/gitClient";
import type { GitLogEntry } from "@/backend/types";

/**
 * One page of the graph as `git log` listed it, and which of its commits are signed, once that
 * was looked up. Both are shared with later loads, so nobody may change them.
 */
export type GraphPage = { readonly entries: readonly GitLogEntry[]; signed?: ReadonlySet<string> };

/** How many repositories keep their last page. A page holds up to some thousands of commits. */
const REPOSITORIES = 8;

const pages = new Map<string, { key: string; page: GraphPage }>();

/** Where each repository folder's graft files are, for as long as `.git` in it stays the same. */
const graftFiles = new Map<string, { dotGit: string; files: string[] }>();

/** Set the entry of `folder`, the newest, and forget the oldest one beyond `REPOSITORIES`. */
function remember<T>(map: Map<string, T>, folder: string, value: T) {
  map.delete(folder);
  map.set(folder, value);
  if (map.size > REPOSITORIES) {
    map.delete(map.keys().next().value!);
  }
}

/**
 * What `.git` in `folder` is: a directory, by its real path, or a file such as a linked worktree
 * or a submodule has, with the directory it names. `null` in a bare repository and in a folder
 * below the top of a work tree, which have none.
 */
async function dotGitOf(folder: string) {
  try {
    const entry = await realpath(path.join(folder, ".git"));
    return (await stat(entry)).isDirectory()
      ? entry
      : JSON.stringify([entry, await readFile(entry, "utf8")]);
  } catch {
    return null;
  }
}

/**
 * The files that give commits other parents than their own: `shallow`, where the history of a
 * shallow clone ends, and `info/grafts`. All worktrees of a repository share them. Git says once
 * where they are, and again when `.git` has changed, as when a submodule's moves into its
 * superproject.
 */
async function findGraftFiles(git: SimpleGit, folder: string) {
  const dotGit = await dotGitOf(folder);
  const known = graftFiles.get(folder);
  if (dotGit !== null && known?.dotGit === dotGit) {
    return known.files;
  }
  const output = await git.raw(["rev-parse", "--git-path", "shallow", "--git-path", "info/grafts"]);
  const files = output.split("\n").slice(0, -1);
  if (files.length !== 2) {
    // A line break in the folder's own name.
    throw new Error("Unexpected rev-parse output");
  }
  const located = files.map((file) => path.resolve(folder, file));
  if (dotGit !== null) {
    remember(graftFiles, folder, { dotGit, files: located });
  }
  return located;
}

/** When `file` was last written and what is in it, or `null` when it does not exist. */
async function readVersion(file: string) {
  try {
    const { ctimeNs } = await stat(file, { bigint: true });
    return [String(ctimeNs), await readFile(file, "utf8")];
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * The state of the files that change commits' parents, as one text to compare, or `null` when
 * they cannot be read or the environment has Git look elsewhere, for shallow history or for the
 * refs that replace commits. The same text twice means that nobody wrote to them in between.
 */
export async function graftState(git: SimpleGit): Promise<string | null> {
  const folder = gitFolderOf(git);
  const { GIT_SHALLOW_FILE: shallow, GIT_REPLACE_REF_BASE: replace } = process.env;
  if (folder === undefined || shallow !== undefined || replace !== undefined) {
    return null;
  }
  try {
    return JSON.stringify(await Promise.all((await findGraftFiles(git, folder)).map(readVersion)));
  } catch {
    return null;
  }
}

/**
 * The page that `read` gets from `git log`, or the repository's last page when nothing it depends
 * on has changed since. Without a commit-graph file, Git goes through the whole history before
 * the first row, and most refreshes come from a saved file, which changes no commit.
 *
 * `request` must hold everything asked of Git: its arguments and, by their IDs, the commits it
 * starts from. A commit's ID fixes its contents and its parents, so the answer depends on nothing
 * else but `grafts`, from `graftState`, and on refs that replace commits, which the caller must
 * have ruled out. With `grafts` null, the page is read and not remembered.
 */
export async function graphPage(
  git: SimpleGit,
  request: string[],
  grafts: string | null,
  read: () => Promise<GitLogEntry[]>
): Promise<GraphPage> {
  const folder = gitFolderOf(git);
  if (folder === undefined || grafts === null) {
    return { entries: await read() };
  }
  const key = createHash("sha256")
    .update(JSON.stringify([gitProcessOf(git)?.gitPath, request, grafts]))
    .digest("hex");
  const known = pages.get(folder);
  if (known?.key === key) {
    remember(pages, folder, known);
    return known.page;
  }
  const page: GraphPage = { entries: await read() };
  // A fetch that deepened the history while Git read it leaves open which history it read.
  if ((await graftState(git)) === grafts) {
    remember(pages, folder, { key, page });
  }
  return page;
}
