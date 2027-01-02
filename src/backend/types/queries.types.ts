import type { GitCommitDetails, GitCommitNode } from "./git.types";

/** How the reads that list refs treat remote-tracking branches. */
type RefScope = {
  showRemoteBranches: boolean;
  /** Remotes whose branches are left out; missing means none. */
  hiddenRemotes?: string[];
};

export type BranchesRequest = RefScope;

/**
 * `branches` lists the checked-out branch first, then other local branches, then any remote ones
 * as `remotes/<remote>/<branch>`. `head` is the checked-out branch's name, if there is one.
 */
export type BranchList = { branches: string[]; head: string | null };

/**
 * `branchName` is `""` for every branch, or an entry of a `BranchList`. Branches whose names match
 * `hiddenBranchPatterns` are left out, apart from the checked-out branch and `shownBranch`, the
 * branch chosen in the header.
 */
export type CommitsRequest = RefScope & {
  branchName: string;
  maxCommits: number;
  hiddenBranchPatterns?: string[];
  shownBranch?: string;
};

/**
 * `head` is HEAD's commit hash, not a branch name. `uncommittedChanges` counts the working tree
 * entries, and is above zero exactly when `commits` opens with the placeholder row `"*"`.
 */
export type CommitPage = {
  commits: GitCommitNode[];
  head: string | null;
  moreCommitsAvailable: boolean;
  uncommittedChanges: number;
};

/** `null` when the revision is not a single commit or Git's answer could not be read. */
export type CommitDetailsResult = { commitDetails: GitCommitDetails | null };

/**
 * `remotes` in JavaScript sort order. `upstream` is the branch's tracked `refs/heads/` branch, and
 * `pushRemote` the remote a push would go to.
 */
export type RemoteSettings = {
  remotes: string[];
  upstream: { remote: string; branchName: string } | null;
  pushRemote: string | null;
};
