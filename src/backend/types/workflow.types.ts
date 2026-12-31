import type { Comparison, HistoryPage } from "./history.types";

export type SubmodulePlan = {
  path: string;
  child: string;
  parentHead: string | null;
  recorded: string;
  committed: string | null;
  head: string;
};
/** The identities and exact tips checked again before a sync. */
export type SyncTips = {
  branch: string;
  /** The workspace chose the branch's upstream. Recheck that choice as well as both tips. */
  followsUpstream?: true;
  remote: string;
  remoteBranch: string;
  local: string;
  remoteHead: string | null;
};
/** The bulk review shows counts without loading any commit history. */
export type SyncSummary = SyncTips & {
  ahead: number;
  behind: number;
  canFastForward: boolean;
};
/** A single-branch review also shows the first page of each history. */
export type SyncPlan = SyncSummary & { incoming: HistoryPage; outgoing: HistoryPage };
export type CleanupBranch = { name: string; hash: string };
export type CleanupPlan = { base: string; branches: CleanupBranch[] };
/** A local branch whose upstream has moved ahead of it, and where it would move. */
export type FastForwardBranch = {
  name: string;
  upstream: string;
  /** The branch's commit now, which the update replaces only if it is still there. */
  from: string;
  to: string;
  behind: number;
  /** The branch checked out here, which moves with a merge instead of a ref update. */
  current: boolean;
};
/** A branch behind its upstream that cannot simply move forward, and why. */
export type FastForwardSkip = {
  name: string;
  upstream: string;
  reason: "diverged" | "worktree" | "uncommitted";
};
export type FastForwardPlan = { branches: FastForwardBranch[]; skipped: FastForwardSkip[] };
/** Why a pull or push across the workspace leaves a branch, or a whole repository, alone. */
export type BulkSkipReason =
  | "operation"
  | "uncommitted"
  | "detached"
  | "noUpstream"
  | "upstreamGone"
  | "diverged"
  | "sharedUpstream"
  | "upToDate";
/** A branch left alone; `""` names a repository skipped with HEAD detached. */
export type BulkSkip = { branch: string; reason: BulkSkipReason };
/**
 * What a pull or push across the workspace would do in one repository. Each sync is the reviewed
 * sync of one branch, which the action checks again just before it runs.
 */
export type BulkSyncPlan = {
  operation: "pull" | "push";
  syncs: SyncSummary[];
  skipped: BulkSkip[];
};
export type BisectState = {
  id: string;
  original: string;
  head: string;
  subject: string;
  good: string[];
  bad: string;
  skipped: string[];
  remaining: number;
  firstBad: string | null;
  ambiguous: boolean;
  terms: { good: string; bad: string };
};
export type WorkflowQuery =
  | { kind: "submodulePlan"; path: string; staged: boolean }
  | { kind: "syncPlan"; branch: string; remote: string; remoteBranch: string }
  | { kind: "upstreamPlan" }
  | { kind: "cleanupPlan" }
  | { kind: "fastForwardPlan" }
  | { kind: "bulkSyncPlan"; operation: "pull" | "push" }
  | { kind: "bisect" };
export type WorkflowQueryData =
  | { kind: "submodulePlan"; plan: SubmodulePlan; comparison: Comparison | null }
  | { kind: "syncPlan"; plan: SyncPlan }
  | { kind: "upstreamPlan"; plan: SyncPlan }
  | { kind: "cleanupPlan"; plan: CleanupPlan }
  | { kind: "fastForwardPlan"; plan: FastForwardPlan }
  | { kind: "bulkSyncPlan"; plan: BulkSyncPlan }
  | { kind: "bisect"; state: BisectState | null; head: string | null };
export type WorkflowAction =
  | { kind: "submodulePointer"; operation: "stage" | "unstage"; plan: SubmodulePlan }
  | { kind: "fetch"; remote: string | null }
  | {
      kind: "sync";
      operation: "push" | "pull";
      plan: SyncSummary;
      setUpstream: boolean;
      force: boolean;
    }
  | { kind: "cleanup"; plan: CleanupPlan }
  | { kind: "fastForward"; branches: FastForwardBranch[] }
  | { kind: "bisectStart"; good: string; bad: string; expectedHead: string }
  | { kind: "bisectMark"; state: BisectState; mark: "good" | "bad" | "skip" | "reset" };
