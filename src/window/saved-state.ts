import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { RepoStorage } from "@/backend/repoManager";
import type { GitRepoSet } from "@/types";

/** Where programs keep what they remember for the user on this system. */
export function stateFolder(
  platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home = os.homedir()
): string {
  switch (platform) {
    case "darwin":
      return path.join(home, "Library", "Application Support", "Branchwise");
    case "win32":
      return path.join(env.LOCALAPPDATA ?? path.join(home, "AppData", "Local"), "Branchwise");
    default:
      return path.join(env.XDG_STATE_HOME || path.join(home, ".local", "state"), "branchwise");
  }
}

/** The records in `file`. One that is missing or damaged holds none. */
function read(file: string): GitRepoSet {
  try {
    const records = JSON.parse(readFileSync(file, "utf8")) as unknown;
    return typeof records === "object" && records !== null && !Array.isArray(records)
      ? (records as GitRepoSet)
      : {};
  } catch {
    return {};
  }
}

/**
 * Keeps how the user looks at each repository in a file of `folder`. Several windows may be open
 * at once, so a save changes only the records this one changed.
 */
export function createSavedState(folder: string): RepoStorage {
  const file = path.join(folder, "repositories.json");
  let known: GitRepoSet = {};
  return {
    getRepos() {
      known = read(file);
      return { ...known };
    },
    saveRepos(records) {
      const merged = { ...read(file) };
      for (const repo of Object.keys(known)) {
        if (!Object.hasOwn(records, repo)) {
          delete merged[repo];
        }
      }
      for (const [repo, record] of Object.entries(records)) {
        if (record !== known[repo]) {
          merged[repo] = record;
        }
      }
      known = { ...records };
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      // Put in place whole, so that another window never reads half of it.
      const next = `${file}.${process.pid}`;
      writeFileSync(next, JSON.stringify(merged), { mode: 0o600 });
      renameSync(next, file);
    }
  };
}
