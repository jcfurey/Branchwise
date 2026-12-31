import { access, realpath, stat } from "node:fs/promises";
import path from "node:path";

import { findGitRepos } from "@/backend/queries/repoSearch";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { searchDirectoryForRepos } from "@/backend/utils/repoSearch";
import { logger } from "@/extension/util/logger";
import { workspaceFolderPaths } from "@/extension/workspace-folders";

/** A workspace folder whose path is not where it really is. */
type Link = { given: string; real: string };

let cache: { key: string; repos: Promise<string[]>; links: Promise<Link[]> } | undefined;
/** Repositories outside the scan that this session opened from Source Control or File History. */
const sessionRepos = new Set<string>();
/** The repositories cloned inside each session repository, searched once per Git path and depth. */
const sessionNested = new Map<string, { key: string; repos: Promise<string[]> }>();
/** The repositories offered by the latest listing and every folder that holds one. */
const offeredFolders = new Set<string>();
let links: Link[] = [];

/**
 * Repositories under the workspace folders. Walking the folders is expensive,
 * so the result is reused until the folders, Git path or search depths change,
 * or `invalidateWorkspaceScan` reports a repository that appeared or vanished.
 */
export function scanWorkspaceRepos(
  gitPath: string,
  maxDepth: number,
  nestedDepth = 0
): Promise<string[]> {
  const folders = workspaceFolderPaths();
  const key = JSON.stringify([folders, gitPath, maxDepth, nestedDepth]);
  if (cache?.key !== key) {
    folders.forEach(warnIfUnreadable);
    const entry = {
      key,
      repos: findGitRepos(folders, gitPath, maxDepth, nestedDepth),
      links: linkedFolders(folders)
    };
    entry.repos.catch(() => {
      if (cache === entry) {
        cache = undefined;
      }
    });
    cache = entry;
  }
  return cache.repos;
}

/** A folder and its children compare at a slash boundary, even for a drive or share root. */
const folderKey = (folder: string) => normalizeRepoPath(folder).replace(/\/+$/, "");

/**
 * Those of `folders` that are reached through a symbolic link, or on Windows under a short name.
 * Git names a repository by where it really is, and VS Code a file by the way its folder was
 * opened, so the two can only be compared knowing both.
 */
async function linkedFolders(folders: string[]): Promise<Link[]> {
  const found = await Promise.all(
    folders.map(async (folder) => {
      const given = folderKey(folder);
      const real = await realpath(folder).then(folderKey, () => given);
      return real === given ? [] : [{ given, real }];
    })
  );
  return found.flat();
}

/** The scan finds nothing in such a folder, without hiding the repositories of the others. */
function warnIfUnreadable(folder: string) {
  void stat(folder)
    .then((entry) => entry.isDirectory())
    .catch(() => false)
    .then((isDirectory) => {
      if (!isDirectory) {
        logger.warn(`Skipping workspace folder that is not a readable directory: ${folder}`);
      }
    });
}

/** `folder` as it was named, and as Git names it when its workspace folder is a link. */
function placesOf(folder: string): string[] {
  const named = folderKey(folder);
  const places = [named];
  for (const { given, real } of links) {
    if (within(named, given)) {
      places.push(real + named.slice(given.length));
    }
  }
  return places;
}

/** Whether the folder `inner` is `outer` or inside it, both as `folderKey` gives them. */
function within(inner: string, outer: string) {
  return inner === outer || inner.startsWith(outer + "/");
}

/**
 * Forget the scan, so that the next listing walks the workspace folders again. `changed` are the
 * paths where something came or went, when they are known: of the repositories this session
 * opened elsewhere, only those around or inside one of them are then searched again for the
 * repositories cloned in them. Searching every one takes Git processes for each, which with
 * dozens of them is seconds, and a change in one says nothing about the others.
 */
export function invalidateWorkspaceScan(changed?: string[]): void {
  cache = undefined;
  if (changed === undefined) {
    sessionNested.clear();
    return;
  }
  const places = changed.flatMap(placesOf);
  for (const repo of sessionNested.keys()) {
    const at = folderKey(repo);
    if (places.some((place) => within(at, place) || within(place, at))) {
      sessionNested.delete(repo);
    }
  }
}

/** Offer `repo` for the rest of the session, even when the workspace scan does not find it. */
export function addSessionRepo(repo: string): void {
  sessionRepos.add(repo);
}

/**
 * The repositories the picker and the Workspace pane offer: the workspace scan, and this
 * session's other repositories that still exist with the repositories cloned inside them.
 */
export async function listRepos(
  gitPath: string,
  maxDepth: number,
  nestedDepth = 0
): Promise<string[]> {
  const scan = scanWorkspaceRepos(gitPath, maxDepth, nestedDepth);
  const [scanned, scannedLinks] = await Promise.all([scan, cache?.links]);
  const extra = await Promise.all(
    [...sessionRepos]
      .filter((repo) => !scanned.includes(repo))
      .map((repo) =>
        // Worktrees and submodules have a .git file instead of a directory.
        access(path.join(repo, ".git")).then(
          () => repo,
          () => {
            sessionRepos.delete(repo);
            return null;
          }
        )
      )
  );
  const opened = extra.filter((repo): repo is string => repo !== null);
  const nested = await Promise.all(
    opened.map((repo) => nestedIn(repo, gitPath, nestedDepth).catch(() => []))
  );
  const offered = [...new Set([...scanned, ...opened, ...nested.flat()])].toSorted((a, b) =>
    a.localeCompare(b)
  );
  // A scan started before a rescan or a panel close can answer after its replacement.
  if (cache?.repos === scan) {
    links = scannedLinks ?? [];
    indexFolders(offered);
  }
  return offered;
}

/**
 * Index each folder once so that deleting many files does not search every repository for
 * each one. Slicing at each slash includes the root as `folderKey` gives it.
 */
function indexFolders(repos: string[]): void {
  offeredFolders.clear();
  for (let folder of repos) {
    while (!offeredFolders.has(folder)) {
      offeredFolders.add(folder);
      const slash = folder.lastIndexOf("/");
      if (slash === -1) {
        break;
      }
      folder = folder.slice(0, slash);
    }
  }
}

/**
 * Whether `folder` is a repository that was offered last, or holds one. Such a folder that has
 * gone took its repositories along, which no other event reports.
 */
export function holdsOfferedRepo(folder: string): boolean {
  return placesOf(folder).some((place) => offeredFolders.has(place));
}

/**
 * The repositories cloned inside the session repository `repo`, and its submodules, as the scan
 * would list them.
 */
function nestedIn(repo: string, gitPath: string, nestedDepth: number): Promise<string[]> {
  if (nestedDepth <= 0) {
    return Promise.resolve([]);
  }
  const key = JSON.stringify([gitPath, nestedDepth]);
  let entry = sessionNested.get(repo);
  if (entry?.key !== key) {
    // The first one found is `repo` itself, or the work tree holding it.
    const found = searchDirectoryForRepos(repo, 0, gitPath, [], nestedDepth);
    entry = { key, repos: found.then((repos) => repos.slice(1)) };
    sessionNested.set(repo, entry);
  }
  return entry.repos;
}
