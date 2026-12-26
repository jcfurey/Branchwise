import { createHash } from "node:crypto";
import { mkdtemp, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { SimpleGit } from "simple-git";

import { gitEnvironment, gitFolderOf, gitProcessOf } from "@/backend/gitClient";
import type { ConflictForecastEntry, ConflictForecastScope } from "@/backend/types";
import { gitVersionAtLeast } from "@/backend/utils/gitVersion";
import { lacksFileContents } from "@/backend/utils/partialClone";
import { type RemoteVisibility, remoteVisibility } from "@/backend/utils/remoteVisibility";
import { readDirectory, readGitCode, readGitRecords } from "@/backend/utils/runGit";

/** Local branches checked at most, those with the newest commits first. */
export const CONFLICT_FORECAST_LIMIT = 50;

/** Remote-tracking branches checked at most, on top of the local ones. */
export const REMOTE_FORECAST_LIMIT = 50;

/**
 * Remote-tracking branches with no commit for this many days are left out: nobody seems to be
 * working on them, and a repository can keep hundreds of them.
 */
export const REMOTE_FORECAST_DAYS = 30;

/** Merges run at once. */
const PARALLEL = 4;

/** Results remembered at most, oldest dropped first. */
const CACHE_SIZE = 1000;

/** Completed forecasts by repository, merge settings and ordered pair of commits. */
const cache = new Map<string, string[]>();

/** Bound the number of paths read and the number of attribute files checked per forecast. */
const PATH_LIMIT = 10_000;
const ATTRIBUTE_LIMIT = 256;

/** Remember which paths to check for the most recent sets of tips. */
const attributeFiles = new Map<string, string[] | null>();

/**
 * Only files that differ between the two tips can need a merge driver. Check
 * their directories and ancestors, including attribute files yet to be created.
 * Give all comparisons to one Git process without scanning the working tree.
 */
async function mergeAttributes(git: SimpleGit, folder: string, head: string, tips: string[]) {
  const input = tips
    .toSorted()
    .map((tip) => `${head} ${tip}\n`)
    .join("");
  const key = folder + "\0" + input;
  const previous = attributeFiles.get(key);
  if (previous !== undefined) {
    return previous;
  }
  // For a very wide change, run the forecast uncached.
  const { records, more } = await readGitRecords(
    git,
    [
      "diff-tree",
      "--stdin",
      "--name-only",
      "--no-commit-id",
      "-r",
      "--no-renames",
      "--no-relative",
      "-z"
    ],
    PATH_LIMIT,
    { cwd: folder, input }
  );
  const files = new Set([path.join(folder, ".gitattributes")]);
  if (!more) {
    for (const record of records) {
      let dir = path.posix.dirname(record.toString());
      while (dir !== ".") {
        const file = path.join(folder, dir, ".gitattributes");
        if (files.has(file)) {
          break;
        }
        files.add(file);
        dir = path.posix.dirname(dir);
      }
      if (files.size > ATTRIBUTE_LIMIT) {
        break;
      }
    }
  }
  const paths = more || files.size > ATTRIBUTE_LIMIT ? null : [...files];
  if (attributeFiles.size >= 32) {
    attributeFiles.delete(attributeFiles.keys().next().value!);
  }
  attributeFiles.set(key, paths);
  return paths;
}

/**
 * Two clones can disagree about a merge. A fetch can reveal a common ancestor in a
 * shallow clone, and repository attributes can change how a file is merged. Check
 * those inputs once for the whole forecast, without reading configuration contents.
 */
async function forecastScope(git: SimpleGit, files: string[], head: string, tips: string[]) {
  const folder = gitFolderOf(git) ?? (await readDirectory(git));
  try {
    const attributes = await mergeAttributes(git, folder, head, tips);
    if (attributes === null) {
      return null;
    }
    const inputs = [...files, ...attributes];
    const stamps = await Promise.all(
      inputs.map(async (file) => {
        try {
          const { ino, mtimeNs, ctimeNs, size } = await stat(file, { bigint: true });
          return [file, ino, mtimeNs, ctimeNs, size].join(":");
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") {
            return "";
          }
          throw error;
        }
      })
    );
    return createHash("sha256")
      .update([folder, ...stamps.filter(Boolean)].join("\0"))
      .digest("hex");
  } catch {
    // If the merge settings cannot be checked, do the merges again.
    gitProcessOf(git)?.abort?.throwIfAborted();
    return null;
  }
}

/**
 * Where the merges of one forecast write their objects: a folder of its own, made for the first
 * merge that runs and deleted with `dispose`, while the repository's objects are still read.
 * `merge-tree --write-tree` writes each merged tree and file; in the repository they would pile
 * up, a few for every branch after every refresh, and a repository that cannot be written to
 * would have no forecast at all.
 */
function scratchObjects(git: SimpleGit, objects: string) {
  let made: Promise<{ directory: string; cwd: string; env: NodeJS.ProcessEnv }> | undefined;
  const make = async () => {
    const cwd = await readDirectory(git);
    const directory = await mkdtemp(path.join(os.tmpdir(), "branchwise-forecast-"));
    const alternates = [objects, process.env["GIT_ALTERNATE_OBJECT_DIRECTORIES"]];
    return {
      directory,
      cwd,
      env: {
        ...gitEnvironment(),
        GIT_OBJECT_DIRECTORY: directory,
        GIT_ALTERNATE_OBJECT_DIRECTORIES: alternates.filter(Boolean).join(path.delimiter)
      }
    };
  };
  return {
    /** The environment and the folder for a merge, both asked of Git once for all of them. */
    where: async () => {
      const { env, cwd } = await (made ??= make());
      return { env, cwd };
    },
    async dispose() {
      const scratch = await made?.catch(() => null);
      if (scratch) {
        await rm(scratch.directory, { recursive: true, force: true });
      }
    }
  };
}

/**
 * The files that merging `tip` into `head` would leave in conflict, from a merge Git runs
 * entirely in memory: the work tree, the index and every ref stay as they are, and what the
 * merge writes goes to `scratch`. A failed merge attempt is never cached.
 */
async function conflictedFiles(
  git: SimpleGit,
  head: string,
  tip: string,
  scratch: ReturnType<typeof scratchObjects>,
  scope: string | null
) {
  const key = scope === null ? null : `${scope}\0${head}:${tip}`;
  if (key !== null && cache.has(key)) {
    return cache.get(key)!;
  }
  try {
    const { stdout, code } = await readGitCode(
      git,
      ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", head, tip],
      [0, 1],
      await scratch.where()
    );
    // The new tree's ID, then each conflicted path, all ending in NUL.
    const files = code === 0 ? [] : stdout.split("\0").slice(1).filter(Boolean);
    if (key !== null) {
      if (cache.size >= CACHE_SIZE) {
        cache.delete(cache.keys().next().value!);
      }
      cache.set(key, files);
    }
    return files;
  } catch (error) {
    // A merge stopped because its request was cancelled says nothing about the commits.
    if (gitProcessOf(git)?.abort?.aborted === true) {
      throw error;
    }
    return null;
  }
}

/** What `for-each-ref` reports of each branch, its fields separated by NUL. */
const FIELDS = [
  "%(refname)",
  "%(objectname)",
  "%(committerdate:unix)",
  "%(committername)",
  "%(upstream)",
  "%(symref)"
].join("%00");

type ListedRef = {
  ref: string;
  tip: string;
  date: number;
  committer: string;
  upstream: string;
  symref: string;
};

function parseRefs(output: string): ListedRef[] {
  return output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", tip = "", date = "", committer = "", upstream = "", symref = ""] =
        line.split("\0");
      return { ref, tip, date: Number(date) || 0, committer, upstream, symref };
    });
}

type Candidate = { branch: string; remote: boolean; tip: string; date: number; committer: string };

function candidate(row: ListedRef, remote: boolean): Candidate {
  const prefix = remote ? "refs/remotes/" : "refs/heads/";
  return {
    branch: row.ref.slice(prefix.length),
    remote,
    tip: row.tip,
    date: row.date,
    committer: row.committer
  };
}

/**
 * The remote-tracking branches worth trying, newest first: recent ones that hold work HEAD does
 * not have, as far as Git can tell someone else's. `listed` are the local branches tried already;
 * their upstreams are left out, as is the upstream of HEAD's own branch (which is only "behind"),
 * and any branch at the same commit as a local one, whose entry already says it all. So are
 * `<remote>/HEAD` and the branches the graph hides.
 */
async function remoteCandidates(
  git: SimpleGit,
  head: string,
  listed: ListedRef[],
  visibility: RemoteVisibility
): Promise<Candidate[]> {
  const [remoteRefs, localRefs, { excluded }] = await Promise.all([
    git.raw([
      "for-each-ref",
      `--no-merged=${head}`,
      "--sort=-committerdate",
      `--format=${FIELDS}`,
      "refs/remotes/"
    ]),
    git.raw(["for-each-ref", "--format=%(HEAD)%00%(objectname)%00%(upstream)", "refs/heads/"]),
    remoteVisibility(git, {
      showRemoteBranches: true,
      hiddenRemotes: visibility.hiddenRemotes ?? [],
      hiddenBranchPatterns: visibility.hiddenBranchPatterns ?? []
    })
  ]);
  const skipped = new Set(listed.map((row) => row.upstream));
  const localTips = new Set<string>();
  for (const line of localRefs.split("\n").filter(Boolean)) {
    const [current = "", tip = "", upstream = ""] = line.split("\0");
    localTips.add(tip);
    if (current === "*") {
      skipped.add(upstream);
    }
  }
  skipped.delete("");
  const cutoff = Date.now() / 1000 - REMOTE_FORECAST_DAYS * 24 * 60 * 60;
  const chosen: Candidate[] = [];
  // Newest first, so the first branch past the cutoff ends the list.
  for (const row of parseRefs(remoteRefs)) {
    if (row.date < cutoff || chosen.length >= REMOTE_FORECAST_LIMIT) {
      break;
    }
    if (
      row.symref !== "" ||
      row.ref.endsWith("/HEAD") ||
      skipped.has(row.ref) ||
      localTips.has(row.tip) ||
      excluded.has(row.ref.slice("refs/remotes/".length))
    ) {
      continue;
    }
    chosen.push(candidate(row, true));
  }
  return chosen;
}

/**
 * The branches that would not merge cleanly into HEAD, each with its conflicted files and the
 * committer and date of its last commit: local branches first, then with `localAndRemote` the
 * remote-tracking branches `remoteCandidates` picks. Only branches HEAD does not contain yet are
 * tried, so HEAD's own branch never is. Empty when the scope is `off`, when HEAD has no commit
 * yet, or when Git is older than 2.38.
 */
export async function loadConflictForecast(
  git: SimpleGit,
  options: RemoteVisibility & { scope: ConflictForecastScope } = { scope: "local" }
): Promise<ConflictForecastEntry[]> {
  // `merge-tree --write-tree` came in Git 2.38.
  if (options.scope === "off" || !(await gitVersionAtLeast(git, 2, 38))) {
    return [];
  }
  // Ask for absolute paths so linked worktrees use the common repository's
  // attributes and the correct worktree settings. This also works in bare repos.
  const [objects, attributes, config, worktreeConfig, shallow, head] = (
    await git
      .raw([
        "rev-parse",
        "--path-format=absolute",
        "--git-path",
        "objects",
        "--git-path",
        "info/attributes",
        "--git-path",
        "config",
        "--git-path",
        "config.worktree",
        "--is-shallow-repository",
        "--verify",
        "--quiet",
        "HEAD^{commit}"
      ])
      .catch(() => "")
  ).split("\n");
  // Merging takes the contents of every file both sides changed. A clone without them would
  // fetch each from its remote, again after every refresh, since what a forecast writes or
  // fetches is thrown away with its scratch folder.
  if (
    !head ||
    !objects ||
    !attributes ||
    !config ||
    !worktreeConfig ||
    (await lacksFileContents(git))
  ) {
    return [];
  }
  const local = parseRefs(
    await git.raw([
      "for-each-ref",
      `--no-merged=${head}`,
      "--sort=-committerdate",
      `--count=${CONFLICT_FORECAST_LIMIT}`,
      `--format=${FIELDS}`,
      "refs/heads/"
    ])
  );
  const branches = local.map((row) => candidate(row, false));
  if (options.scope === "localAndRemote" && options.showRemoteBranches !== false) {
    branches.push(...(await remoteCandidates(git, head, local, options)));
  }
  // Several branches can point at the same commit. Try it once, then present
  // every affected branch in the original order, even without a persistent cache.
  const tips = [...new Set(branches.map((branch) => branch.tip))];
  const byTip = new Map<string, string[]>();
  const scope =
    shallow === "false" && tips.length > 0
      ? await forecastScope(git, [attributes, config, worktreeConfig], head, tips)
      : null;
  const scratch = scratchObjects(git, objects);
  try {
    for (let start = 0; start < tips.length; start += PARALLEL) {
      // A few merges at a time, so that a repository with many branches stays responsive.
      // eslint-disable-next-line no-await-in-loop
      await Promise.all(
        tips.slice(start, start + PARALLEL).map(async (tip) => {
          const files = await conflictedFiles(git, head, tip, scratch, scope);
          if (files?.length) {
            byTip.set(tip, files);
          }
        })
      );
    }
  } finally {
    await scratch.dispose();
  }
  const conflicts: ConflictForecastEntry[] = [];
  for (const { branch, remote, committer, date, tip } of branches) {
    const files = byTip.get(tip);
    if (files !== undefined) {
      conflicts.push({ branch, remote, committer, date, files });
    }
  }
  return conflicts;
}
