import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { gitProcessOf } from "@/backend/gitClient";
import type { ReplayForecast, ReplayForecastQuery } from "@/backend/types";
import { gitVersionAtLeast } from "@/backend/utils/gitVersion";
import { MERGE_TREE, parseMergeTree, scratchObjectsEnv } from "@/backend/utils/mergeTree";
import { readDirectory, readGitCode } from "@/backend/utils/runGit";
import { resolveCommit } from "@/backend/utils/validation";

/** Commits replayed at most. A longer replay is not forecast at all. */
export const REPLAY_FORECAST_LIMIT = 200;

/** Forecasts remembered at most, oldest dropped first. */
const CACHE_SIZE = 200;

/**
 * Forecasts by their inputs. Every input is a commit ID, so an answer never goes stale, except
 * in a shallow clone, where a fetch can reveal more history: nothing is remembered there.
 */
const cache = new Map<string, ReplayForecast>();

/** A commit to replay. `upstream` marks one whose change the target already has. */
type Commit = { hash: string; parents: string[]; subject: string; upstream: boolean };

/** Where one commit's replay ended: the new commit and its tree, or the files left in conflict. */
type Step = { commit: string; tree: string } | { files: string[] };

/** The parent of a commit that has none: the empty tree. */
const NO_PARENT = "";

type Replayer = {
  /**
   * Merge `theirs` into `ours` from `base`, or from their merge bases when `base` is `null`, and
   * commit the result on `parents`, so that the next merge can start from it.
   */
  step(base: string | null, ours: string, theirs: string, parents: string[]): Promise<Step>;
  /** The tree of a commit. */
  treeOf(commit: string): Promise<string>;
};

/** Fixed details for throwaway commits, which never need the user's identity. */
const THROWAWAY_IDENTITY = {
  GIT_AUTHOR_NAME: "Branchwise",
  GIT_AUTHOR_EMAIL: "forecast@branchwise.invalid",
  GIT_AUTHOR_DATE: "1000000000 +0000",
  GIT_COMMITTER_NAME: "Branchwise",
  GIT_COMMITTER_EMAIL: "forecast@branchwise.invalid",
  GIT_COMMITTER_DATE: "1000000000 +0000"
};

/**
 * Run `replay` with Git writing every new object, the merged trees and the throwaway commits,
 * to a folder of its own that is deleted afterwards, while existing objects are still read from
 * the repository. Nothing is written to the repository at all, not even unreachable objects.
 */
async function withScratchObjects<T>(
  git: SimpleGit,
  replay: (replayer: Replayer) => Promise<T>
): Promise<T> {
  const objects = (
    await git.raw(["rev-parse", "--path-format=absolute", "--git-path", "objects"])
  ).trim();
  const cwd = await readDirectory(git);
  const scratch = await mkdtemp(path.join(os.tmpdir(), "branchwise-forecast-"));
  const env = { ...scratchObjectsEnv(scratch, objects), ...THROWAWAY_IDENTITY };
  const read = async (args: string[], codes = [0]) => {
    // Each command is short, so a cancelled request stops before its next one.
    gitProcessOf(git)?.abort?.throwIfAborted();
    return readGitCode(git, args, codes, { env, cwd });
  };
  const commit = async (tree: string, parents: string[]) => {
    const { stdout } = await read([
      "commit-tree",
      "--no-gpg-sign",
      ...parents.flatMap((parent) => ["-p", parent]),
      "-m",
      "forecast",
      tree
    ]);
    return stdout.trim();
  };
  let empty: Promise<string> | undefined;
  const orEmpty = (hash: string) => {
    if (hash !== NO_PARENT) {
      return hash;
    }
    empty ??= read(["hash-object", "-t", "tree", "-w", "--stdin"]).then(({ stdout }) =>
      commit(stdout.trim(), [])
    );
    return empty;
  };
  const replayer: Replayer = {
    async step(base, ours, theirs, parents) {
      const { stdout, code } = await read(
        [
          ...MERGE_TREE,
          base === null
            ? // A rebase repeats such a merge without a question.
              "--allow-unrelated-histories"
            : `--merge-base=${await orEmpty(base)}`,
          ours,
          await orEmpty(theirs)
        ],
        [0, 1]
      );
      // Git also exits with 1 for some arguments it cannot use, and then prints no tree.
      const { tree, files } = parseMergeTree(stdout);
      if (tree === null) {
        throw new Error(l10n.t("Git could not forecast this replay."));
      }
      return code === 0 ? { commit: await commit(tree, parents), tree } : { files };
    },
    async treeOf(hash) {
      const { stdout } = await read(["rev-parse", "--verify", `${await orEmpty(hash)}^{tree}`]);
      return stdout.trim();
    }
  };
  try {
    return await replay(replayer);
  } finally {
    await rm(scratch, { recursive: true, force: true, maxRetries: 3 });
  }
}

function stopAt(commit: Commit, files: string[], replayed: number): ReplayForecast {
  return { stop: { hash: commit.hash, subject: commit.subject, files }, replayed };
}

/**
 * Replay `commits` one by one onto `onto`, as `git cherry-pick` or `git revert` would. A merge
 * is taken against its parent `mainline`, and left out without one, as Git would refuse it. Git
 * also stops at a commit of which nothing is left to apply, unless it is one of `folded`.
 */
async function replayList(
  replayer: Replayer,
  onto: string,
  commits: Commit[],
  revert: boolean,
  mainline: number,
  folded: Set<string>
): Promise<ReplayForecast> {
  let current = onto;
  /** The tree of `current`, read only once a merge needs it. */
  let tree: string | undefined;
  let replayed = 0;
  for (const commit of commits) {
    const merge = commit.parents.length > 1;
    if (merge && mainline < 1) {
      continue;
    }
    const parent = commit.parents[merge ? mainline - 1 : 0] ?? NO_PARENT;
    // A pick onto its own parent changes nothing, so it needs no merge.
    if (!revert && current === parent) {
      current = commit.hash;
      tree = undefined;
      replayed += 1;
      continue;
    }
    // Each commit starts from where the one before it ended.
    // eslint-disable-next-line no-await-in-loop
    tree ??= await replayer.treeOf(current);
    // eslint-disable-next-line no-await-in-loop
    const step = await (revert
      ? replayer.step(commit.hash, current, parent, [current])
      : replayer.step(parent, current, commit.hash, [current]));
    if ("files" in step) {
      return stopAt(commit, step.files, replayed);
    }
    if (step.tree === tree && !folded.has(commit.hash)) {
      // A rebase keeps a commit that never changed anything, so only a change that got lost counts.
      // eslint-disable-next-line no-await-in-loop
      const [own, before] = await Promise.all([commit.hash, parent].map(replayer.treeOf));
      if (own !== before) {
        return {
          stop: { hash: commit.hash, subject: commit.subject, files: [], empty: true },
          replayed
        };
      }
    }
    current = step.commit;
    tree = step.tree;
    replayed += 1;
  }
  return { stop: null, replayed };
}

/**
 * `commits` of a branch, which come oldest first, in the order Git replays them: the commits that
 * a merge brings in come before the line it is on, up to a commit that was there already.
 */
function inReplayOrder(commits: Commit[]) {
  const left = new Map(commits.map((commit) => [commit.hash, commit]));
  const tips = commits.flatMap((commit) => commit.parents.slice(1));
  return [...tips, commits.at(-1)?.hash ?? ""].flatMap((tip) => {
    const line: Commit[] = [];
    for (let commit = left.get(tip); commit; commit = left.get(commit.parents[0] ?? "")) {
      left.delete(commit.hash);
      line.push(commit);
    }
    return line.toReversed();
  });
}

/**
 * Replay a branch onto `onto` as `git rebase --rebase-merges onto` does, which is how Branchwise
 * rebases. What forks from `base`, the merge base with HEAD, starts at `onto` instead; what forks
 * from another commit outside the range, as after a merge of `onto`, keeps its fork point. Each
 * commit is picked onto the replayed copy of its parent, and each merge is merged afresh from its
 * replayed parents, unless nothing under it changed. Commits whose change `onto` already has are
 * dropped.
 */
async function replayBranch(
  replayer: Replayer,
  onto: string,
  base: string,
  commits: Commit[]
): Promise<ReplayForecast> {
  const replayedAs = new Map<string, string>();
  /** Where parent `index` of `commit` stands once the commits before it are replayed. */
  const placed = (commit: Commit, index: number) => {
    const parent = commit.parents[index];
    return parent === undefined || parent === base ? onto : (replayedAs.get(parent) ?? parent);
  };
  const replay = async (
    commit: Commit,
    parents: string[]
  ): Promise<{ commit: string } | { files: string[] }> => {
    const [first = onto, ...others] = parents;
    if (others.length === 0) {
      return replayer.step(commit.parents[0] ?? NO_PARENT, first, commit.hash, [first]);
    }
    let current = first;
    for (const other of others) {
      // An octopus merge takes its other parents one at a time.
      // eslint-disable-next-line no-await-in-loop
      const step = await replayer.step(null, current, other, [current, other]);
      if ("files" in step) {
        return step;
      }
      current = step.commit;
    }
    return { commit: current };
  };
  let replayed = 0;
  for (const commit of inReplayOrder(commits)) {
    if (commit.upstream) {
      replayedAs.set(commit.hash, placed(commit, 0));
      continue;
    }
    const parents = commit.parents.map((_, index) => placed(commit, index));
    if (parents.every((parent, index) => parent === commit.parents[index])) {
      // Nothing under the commit changed, so Git keeps it as it is, also one without parents.
      replayedAs.set(commit.hash, commit.hash);
      replayed += 1;
      continue;
    }
    // Each commit starts from the replayed copies of its parents.
    // eslint-disable-next-line no-await-in-loop
    const step = await replay(commit, parents);
    if ("files" in step) {
      return stopAt(commit, step.files, replayed);
    }
    replayedAs.set(commit.hash, step.commit);
    replayed += 1;
  }
  return { stop: null, replayed };
}

/** Parse `--format=%m%x00%H%x00%P%x00%s` records from `log -z`. */
function parseCommits(output: string): Commit[] {
  const fields = output.split("\0");
  const commits: Commit[] = [];
  for (let index = 0; index + 3 < fields.length; index += 4) {
    commits.push({
      upstream: fields[index] === "=",
      hash: fields[index + 1]!,
      parents: fields[index + 2]!.split(" ").filter(Boolean),
      subject: fields[index + 3]!
    });
  }
  return commits;
}

/** The commits `git rebase onto` would consider, oldest first, or `null` when too many. */
async function branchCommits(git: SimpleGit, onto: string, head: string) {
  const count = Number(
    (
      await git.raw([
        "rev-list",
        "--count",
        `--max-count=${REPLAY_FORECAST_LIMIT + 1}`,
        `${onto}..${head}`,
        "--"
      ])
    ).trim()
  );
  if (count > REPLAY_FORECAST_LIMIT) {
    return null;
  }
  // Git leaves out commits whose change `onto` already has, as `--cherry-mark` marks with `=`.
  return parseCommits(
    await git.raw([
      "log",
      "-z",
      "--reverse",
      "--topo-order",
      "--right-only",
      "--cherry-mark",
      "--format=%m%x00%H%x00%P%x00%s",
      `${onto}...${head}`,
      "--"
    ])
  );
}

/** `hashes` in the order given, each with its parents and subject. */
async function listedCommits(git: SimpleGit, hashes: string[]) {
  const commits = parseCommits(
    await git.raw([
      "log",
      "--no-walk=unsorted",
      "-z",
      "--format=%x00%H%x00%P%x00%s",
      "--end-of-options",
      ...hashes.map((hash) => `${hash}^{commit}`),
      "--"
    ])
  );
  if (commits.length !== hashes.length) {
    throw new Error(l10n.t("Git could not forecast this replay."));
  }
  return commits;
}

/** The remembered answer for `key`, or the one `work` gives, remembered unless it can go stale. */
async function remembered(key: string, complete: boolean, work: () => Promise<ReplayForecast>) {
  const known = complete ? cache.get(key) : undefined;
  if (known !== undefined) {
    return known;
  }
  const forecast = await work();
  if (complete) {
    if (cache.size >= CACHE_SIZE) {
      cache.delete(cache.keys().next().value!);
    }
    cache.set(key, forecast);
  }
  return forecast;
}

/**
 * Where replaying commits would first stop with conflicts, and in which files, or with nothing
 * left of a commit's change, from merges Git runs in memory, one commit at a time: the work tree,
 * the index and every ref stay as they are. Later stops are not forecast, since they depend on
 * how the user resolves the first. Needs `merge-tree --merge-base`, which came in Git 2.40.
 */
export async function loadReplayForecast(
  git: SimpleGit,
  query: ReplayForecastQuery
): Promise<ReplayForecast> {
  if (!(await gitVersionAtLeast(git, 2, 40))) {
    return { stop: null, replayed: 0, skipped: "unsupported" };
  }
  const [onto, shallow] = await Promise.all([
    resolveCommit(git, query.onto),
    git.raw(["rev-parse", "--is-shallow-repository"])
  ]);
  const complete = shallow.trim() === "false";
  if (query.mode === "rebase") {
    const head = await resolveCommit(git, "HEAD");
    return remembered(JSON.stringify(["rebase", onto, head]), complete, async () => {
      // A branch that already contains `onto` is up to date: Git replays nothing.
      const { code } = await readGitCode(git, ["merge-base", "--is-ancestor", onto, head], [0, 1]);
      if (code === 0) {
        return { stop: null, replayed: 0 };
      }
      const [commits, bases] = await Promise.all([
        branchCommits(git, onto, head),
        // Exits with 1 when the histories have nothing in common.
        readGitCode(git, ["merge-base", onto, head], [0, 1])
      ]);
      if (commits === null) {
        return { stop: null, replayed: 0, skipped: "limit" };
      }
      return withScratchObjects(git, (replayer) =>
        replayBranch(replayer, onto, bases.stdout.trim(), commits)
      );
    });
  }
  if (query.commits.length > REPLAY_FORECAST_LIMIT) {
    return { stop: null, replayed: 0, skipped: "limit" };
  }
  const commits = await listedCommits(git, query.commits);
  const mainline = query.mainline ?? 0;
  const folded = query.folded ?? [];
  const hashes = commits.map((commit) => commit.hash);
  const key = JSON.stringify([query.mode, onto, mainline, hashes, folded]);
  return remembered(key, complete, () =>
    withScratchObjects(git, (replayer) =>
      replayList(replayer, onto, commits, query.mode === "revert", mainline, new Set(folded))
    )
  );
}
