import type { GitResetMode } from "./git.types";

/** What each action on a branch, tag or commit takes, keyed by its kind. */
type Payloads = {
  /** `message` is ignored when `lightweight` is true, and the page then sends `""`. */
  addTag: { tagName: string; commitHash: string; lightweight: boolean; message: string };
  deleteTag: { tagName: string };
  pushTag: { tagName: string; remote: string };

  createBranch: { commitHash: string; branchName: string };
  deleteBranch: { branchName: string; forceDelete: boolean };
  renameBranch: { oldName: string; newName: string };
  /**
   * `remoteBranch` is `null` for a local branch, or the short `<remote>/<branch>` name to check
   * out from, fetching it first when `fetch` is true.
   */
  checkoutBranch: { branchName: string; remoteBranch: string | null; fetch?: boolean };

  /**
   * `parentIndex` is 0 for an ordinary commit, or the 1-based parent of a merge to replay
   * against, which Git receives as `-m`.
   */
  cherrypickCommit: { commitHash: string; parentIndex: number };
  revertCommit: { commitHash: string; parentIndex: number };
  checkoutCommit: { commitHash: string };
  resetToCommit: { commitHash: string; resetMode: GitResetMode };

  /** `createNewCommit` asks for `--no-ff`. */
  mergeBranch: { branchName: string; createNewCommit: boolean };
  mergeCommit: { commitHash: string; createNewCommit: boolean };

  /** A `null` remote fetches from every remote. */
  fetchRemote: { remote: string | null; prune: boolean };
};

/** The input of the backend function behind the action of kind `T`. */
export type ActionPayload<T extends keyof Payloads> = Payloads[T];

/** An action on a branch, tag or commit, each run by one backend function of its name. */
export type RefAction = { [K in keyof Payloads]: { kind: K } & Payloads[K] }[keyof Payloads];
