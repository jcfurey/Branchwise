import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { createGit, type GitClient } from "@/backend/gitClient";
import { loadOperationKind } from "@/backend/queries/operation";
import type { WorkspaceEntry } from "@/backend/types";
import { readConfig } from "@/backend/utils/config";
import { isRepoWithinPath, normalizeRepoPath } from "@/backend/utils/repoPath";
import { readStatus } from "@/backend/utils/status";

/**
 * Repositories read at once. A read mostly waits for its Git processes to start and finish, so
 * more reads than cores still pay off; the bound keeps a large workspace from starting hundreds
 * of processes together.
 */
const REPOS_IN_FLIGHT = 8;

/** How many paths one `git ls-tree` is asked about, which keeps its command line short. */
const PATHS_PER_PROCESS = 100;

/**
 * The submodules the index records, each with the commit recorded there and the one HEAD has, or
 * `null` when HEAD has none.
 */
export async function submoduleLinks(git: GitClient) {
  // An index can hold many thousands of files and only a few submodules, so it is searched for
  // their mode rather than taken apart file by file.
  const index = "\0" + (await git.raw(["ls-files", "--stage", "-z"]));
  const links: { path: string; recorded: string }[] = [];
  for (let at = index.indexOf("\x00160000 "); at >= 0; at = index.indexOf("\x00160000 ", at + 1)) {
    const match = /^160000 ([a-f0-9]+) 0\t([\s\S]+)$/.exec(
      index.slice(at + 1, index.indexOf("\0", at + 1))
    );
    if (match) {
      links.push({ path: match[2]!, recorded: match[1]! });
    }
  }
  const committed = new Map<string, string>();
  for (let at = 0; at < links.length; at += PATHS_PER_PROCESS) {
    const paths = links.slice(at, at + PATHS_PER_PROCESS).map((link) => ":(literal)" + link.path);
    // Before the first commit there is no HEAD to read.
    // eslint-disable-next-line no-await-in-loop
    const tree = await git.raw(["ls-tree", "-z", "HEAD", "--", ...paths]).catch(() => "");
    for (const entry of tree.split("\0")) {
      const match = /^160000 commit ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
      if (match) {
        committed.set(match[2]!, match[1]!);
      }
    }
  }
  return links.map(({ path: file, recorded }) => ({
    path: file,
    recorded,
    committed: committed.get(file) ?? null
  }));
}

/** The `.gitmodules` of the work tree at `top`, without which it has no submodules, or `null`. */
function readModules(top: string) {
  return readFile(path.join(top, ".gitmodules"), "utf8").catch(() => null);
}

/** Whether the settings keep changes in some submodules out of status. */
async function hidesChanges(git: GitClient) {
  return (await readConfig(git, "^(submodule\\..*\\.ignore|diff\\.ignoresubmodules)$")).size > 0;
}

/**
 * The status of a repository with the submodules in `modules`, if it has any. To find changes
 * inside submodules, Git runs another status in each one. The scan does that as well, so they are
 * left out here, and `derived` says to add them from the submodules' own reads. Where a setting
 * hides some of them, only Git knows what to leave out, and it looks for itself.
 */
async function statusOf(git: GitClient, modules: string | null) {
  const derived =
    modules !== null && !/^\s*ignore\s*=/im.test(modules) && !(await hidesChanges(git));
  return { derived, ...(await readStatus(git, derived ? ["--ignore-submodules=dirty"] : [])) };
}

/** When the `FETCH_HEAD` in `folder` was written, in seconds since 1970, or `null`. */
function fetchedIn(folder: string) {
  return stat(path.join(folder, "FETCH_HEAD")).then(
    (file) => Math.floor(file.mtimeMs / 1000),
    () => null
  );
}

/**
 * What needs attention in a repository besides its changed files: which branches have an
 * upstream, how many other branches are ahead of theirs, how many stashes there are and when it
 * last fetched. One ref listing answers the branch questions; the stash count needs a second Git
 * process only when there is a stash.
 */
async function attention(git: GitClient, directory: string, common: string) {
  const [refs, remotes, fetched] = await Promise.all([
    git.raw([
      "for-each-ref",
      "--format=%(refname)%00%(HEAD)%00%(upstream:short)%00%(upstream:track)",
      "refs/heads/",
      "refs/stash"
    ]),
    git.raw(["remote"]),
    // FETCH_HEAD is rewritten by every fetch, even one that brings nothing new, but only in
    // the Git directory of the worktree the fetch ran in. The remote-tracking branches it
    // updates belong to every worktree, so the newest of this worktree's and the main one's
    // tells when they were last brought up to date, as far as it can be told.
    Promise.all([...new Set([directory, common])].map(fetchedIn)).then((times) =>
      times.reduce<number | null>(
        (newest, time) => (time !== null && (newest === null || time > newest) ? time : newest),
        null
      )
    )
  ]);
  let upstream: string | null = null;
  let aheadBranches = 0;
  let stashed = false;
  for (const line of refs.split("\n").filter(Boolean)) {
    const [name = "", head = "", tracked = "", track = ""] = line.split("\0");
    if (name === "refs/stash") {
      stashed = true;
    } else if (head === "*") {
      upstream = tracked || null;
    } else if (/ahead \d+/.test(track)) {
      aheadBranches++;
    }
  }
  const stashes = stashed
    ? Number((await git.raw(["rev-list", "--walk-reflogs", "--count", "refs/stash"])).trim())
    : 0;
  return {
    upstream,
    aheadBranches,
    stashes,
    remotes: remotes.split("\n").filter(Boolean).length,
    fetched
  };
}

/** A submodule as its superproject's index and HEAD record it. */
type SubmoduleLink = Awaited<ReturnType<typeof submoduleLinks>>[number];

/** A repository's last read, and when it began. */
type Read = {
  entry: WorkspaceEntry;
  /** The submodules its index records. */
  children: SubmoduleLink[];
  /** The paths of those whose own changes, if any, are not in the entry's count yet. */
  uncounted: ReadonlySet<string>;
  started: number;
};

/** The workspace's repositories as their last reads left them, and a way to read them again. */
export type WorkspaceStatus = {
  /**
   * Read `repos`, their submodules and their submodules' submodules, and list them, each with its
   * parent: the superproject of a submodule, otherwise the innermost listed repository holding
   * it. With `around`, only that repository, the listed repositories holding it and the
   * repositories inside it are read, and the others are listed as their last read left them; a
   * repository never read is left out.
   */
  list(
    repos: string[],
    gitPath: string,
    options?: { signal?: AbortSignal | undefined; around?: string | undefined }
  ): Promise<WorkspaceEntry[]>;
};

/**
 * Remember each repository's last read, so that a listing can read only the selected repository
 * and still list the rest. Of two reads of one repository, the one that began later is kept: a
 * long listing that finishes after a short one never brings back what the short one replaced.
 *
 * Bound concurrency keeps a workspace with many submodules responsive. Each lane reads the next
 * repository as soon as its last one is done, so one slow repository holds up only its own lane,
 * and the submodules a read finds join the queue.
 */
export function createWorkspaceStatus(): WorkspaceStatus {
  const reads = new Map<string, Read>();
  let started = 0;
  return {
    async list(repos, gitPath, { signal, around } = {}) {
      const listed = [...new Set(repos.map(normalizeRepoPath))];
      const centre = around === undefined ? undefined : normalizeRepoPath(around);
      const wanted = (repo: string) =>
        centre === undefined || isRepoWithinPath(repo, centre) || isRepoWithinPath(centre, repo);
      const queue = listed.filter(wanted);
      const queued = new Set(queue);
      const before = started;
      await drain(queue, async (repo, pump) => {
        signal?.throwIfAborted();
        const start = ++started;
        const read = await readEntry(repo, gitPath, signal, (links) => {
          for (const child of links) {
            const childPath = normalizeRepoPath(path.join(repo, child.path));
            if (wanted(childPath) && !queued.has(childPath)) {
              queued.add(childPath);
              queue.push(childPath);
            }
          }
          // Status can spend most of its time checking the submodules. Start their own
          // reads as soon as the index names them, using any free lanes.
          pump();
        });
        if ((reads.get(repo)?.started ?? 0) < start) {
          reads.set(repo, { ...read, started: start });
        }
      });
      const listing = arrange(listed, reads);
      if (centre === undefined) {
        // Forget repositories that left the workspace, but never the results of a newer scan.
        const kept = new Set(listing.map((entry) => entry.path));
        for (const [repo, read] of reads) {
          if (read.started <= before && !kept.has(repo)) {
            reads.delete(repo);
          }
        }
      }
      return listing;
    }
  };
}

/** Read and list `repos` and their submodules, as `WorkspaceStatus.list` does, from scratch. */
export function loadWorkspace(
  repos: string[],
  gitPath: string,
  signal?: AbortSignal
): Promise<WorkspaceEntry[]> {
  return createWorkspaceStatus().list(repos, gitPath, { signal });
}

/**
 * `listed` and the submodules their reads record, from the last read of each, every one with its
 * parent. A repository never read is left out. The entries are copies, so the reads stay as Git
 * gave them.
 */
function arrange(listed: string[], reads: ReadonlyMap<string, Read>): WorkspaceEntry[] {
  const links = new Map<
    string,
    Pick<WorkspaceEntry, "parent" | "submodulePath" | "recorded" | "committed">
  >();
  const found: WorkspaceEntry[] = [];
  /** How many changes each repository has, with one for each submodule that has any. */
  const dirty = new Map<string, number>();
  const visit = (repo: string) => {
    const read = reads.get(repo);
    if (read === undefined || dirty.has(repo)) {
      return;
    }
    found.push(read.entry);
    let count = read.entry.dirty;
    dirty.set(repo, count);
    for (const child of read.children) {
      const childPath = normalizeRepoPath(path.join(repo, child.path));
      links.set(childPath, {
        parent: repo,
        submodulePath: child.path,
        recorded: child.recorded,
        committed: child.committed
      });
      visit(childPath);
      if (read.uncounted.has(child.path) && (dirty.get(childPath) ?? 0) > 0) {
        count++;
      }
    }
    dirty.set(repo, count);
  };
  listed.forEach(visit);
  const list = found.map((entry) => {
    const link = links.get(entry.path);
    // A submodule not yet checked out is expected, not an error.
    return Object.assign({}, entry, link, {
      dirty: dirty.get(entry.path)!,
      error: !entry.initialized && link ? null : entry.error
    });
  });
  // A repository cloned inside another one, rather than added as its submodule, goes under the
  // nearest repository whose folder holds it.
  const paths = new Map(list.map((entry) => [folderKey(entry.path), entry.path]));
  for (const entry of list) {
    if (entry.parent === null) {
      entry.parent = enclosingRepo(entry.path, paths);
    }
  }
  return list.toSorted((a, b) => a.path.localeCompare(b.path));
}

/**
 * Run `read` on every item of `queue`, at most `REPOS_IN_FLIGHT` at once, starting the next item
 * whenever one finishes. Items that a read appends to `queue` are run too. The first failure
 * rejects, and no further item starts.
 */
function drain(
  queue: string[],
  read: (item: string, pump: () => void) => Promise<void>
): Promise<void> {
  return new Promise((resolve, reject) => {
    let next = 0;
    let running = 0;
    let done = false;
    const pump = () => {
      if (done) {
        return;
      }
      while (running < REPOS_IN_FLIGHT && next < queue.length) {
        running++;
        read(queue[next++]!, pump).then(
          () => {
            running--;
            pump();
          },
          (error: unknown) => {
            done = true;
            reject(error);
          }
        );
      }
      if (running === 0) {
        done = true;
        resolve();
      }
    };
    pump();
  });
}

/** The status of the repository at `repo`, and the submodules its index records. */
async function readEntry(
  repo: string,
  gitPath: string,
  signal: AbortSignal | undefined,
  found: (links: SubmoduleLink[]) => void
): Promise<Omit<Read, "started">> {
  const entry: WorkspaceEntry = {
    path: repo,
    parent: null,
    submodulePath: null,
    recorded: null,
    committed: null,
    head: null,
    branch: "",
    dirty: 0,
    ahead: 0,
    behind: 0,
    initialized: false,
    error: null,
    operation: null,
    conflicts: 0,
    stashes: 0,
    detached: false,
    upstream: null,
    aheadBranches: 0,
    remotes: 0,
    fetched: null
  };
  try {
    const git = createGit(repo, gitPath, signal);
    const [top = "", directory = "", common = ""] = (
      await git.raw(["rev-parse", "--show-toplevel", "--absolute-git-dir", "--git-common-dir"])
    ).split("\n");
    if (normalizeRepoPath(top) !== repo) {
      return { entry, children: [], uncounted: new Set() };
    }
    entry.initialized = true;
    const shared = path.resolve(repo, common || directory);
    entry.common = normalizeRepoPath(shared);
    const modules = await readModules(top);
    const [status, children, operation, extra] = await Promise.all([
      statusOf(git, modules),
      modules === null
        ? []
        : submoduleLinks(git).then((links) => {
            found(links);
            return links;
          }),
      loadOperationKind(git, directory),
      attention(git, directory, shared)
    ]);
    const { files, derived, ...checkedOut } = status;
    Object.assign(entry, extra, checkedOut, {
      operation,
      dirty: files.length,
      conflicts: files.filter((file) => file.conflicted).length
    });
    const listed = new Set(files.map((file) => file.path));
    const uncounted = children.map((child) => child.path).filter((file) => !listed.has(file));
    return { entry, children, uncounted: new Set(derived ? uncounted : []) };
  } catch (error) {
    signal?.throwIfAborted();
    entry.error = error instanceof Error ? error.message : String(error);
    return { entry, children: [], uncounted: new Set() };
  }
}

/** Compare folders as path.relative does, ignoring case on Windows. */
function folderKey(repo: string) {
  const absolute = path.resolve(repo);
  return process.platform === "win32" ? absolute.toLowerCase() : absolute;
}

/** Look up the ancestors of each folder instead of comparing every pair of repositories. */
function enclosingRepo(repo: string, repos: ReadonlyMap<string, string>): string | null {
  let folder = folderKey(repo);
  for (;;) {
    const parent = path.dirname(folder);
    if (parent === folder) {
      return null;
    }
    const enclosing = repos.get(parent);
    if (enclosing !== undefined) {
      return enclosing;
    }
    folder = parent;
  }
}
