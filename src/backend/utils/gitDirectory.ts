import { readFile } from "node:fs/promises";
import path from "node:path";

import type { GitClient } from "@/backend/gitClient";

const gitDirectories = new WeakMap<GitClient, Promise<string>>();

/**
 * The Git directory of the client's worktree. A client is made for one request in one folder, so
 * it asks Git once and remembers the answer; a failure, as from a cancelled request, is not
 * remembered.
 */
export function gitDirectory(git: GitClient): Promise<string> {
  let answer = gitDirectories.get(git);
  if (answer === undefined) {
    answer = git
      .raw(["rev-parse", "--absolute-git-dir"])
      .then((output) => output.replace(/\n$/, ""));
    gitDirectories.set(git, answer);
    answer.catch(() => gitDirectories.delete(git));
  }
  return answer;
}

export async function readOptional(filename: string) {
  try {
    return await readFile(filename, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

/**
 * The repository's common Git directory, shared by all its worktrees like the refs are. A linked
 * worktree's own Git directory names it in its `commondir` file.
 */
export async function commonDirectory(directory: string) {
  const common = await readOptional(path.join(directory, "commondir"));
  return common === null ? directory : path.resolve(directory, common.trim());
}
