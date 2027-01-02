export type RemoteDetails = {
  name: string;
  /** The addresses as the configuration has them, which is what editing a remote writes back. */
  fetchUrls: string[];
  pushUrls: string[];
  /**
   * The address Git makes of the first fetch address through `url.<base>.insteadOf`, such as
   * `git@github.com:owner/repo` for `gh:owner/repo`. Left out when Git takes it as it is.
   */
  resolvedUrl?: string;
  /**
   * The remote's default branch, as `refs/remotes/<name>/HEAD` names it, such as `main`. Left
   * out when that ref is missing, as it is until a clone or `git remote set-head` records it.
   */
  defaultBranch?: string;
};
/** A ref and the commit it points to. An annotated tag reports the commit, not the tag object. */
export type RefDetails = { name: string; hash: string };
/** A branch, remote branch or tag offered by Go to, with the subject of its commit. */
export type RefTarget = GitRef & { subject: string };
export type BranchDetails = {
  name: string;
  hash: string;
  upstream: string;
  ahead: number;
  behind: number;
  gone: boolean;
  /** When the branch's last commit was committed, in seconds since 1970; 0 when unknown. */
  date: number;
  /** Whether HEAD already contains the branch's last commit, as for HEAD's own branch. */
  merged: boolean;
};
export type WorktreeDetails = {
  path: string;
  head: string;
  branch: string;
  bare: boolean;
  locked: boolean;
  prunable: boolean;
};
/**
 * What a check of another worktree found: uncommitted changes to tracked files or none, a folder
 * that is gone, or no answer, because the check timed out, failed or was over the limit.
 */
export type WorktreeChange = {
  path: string;
  state: "dirty" | "clean" | "missing" | "unchecked";
};
/** Values of the `branchwise.conflictForecast` setting: which branches the forecast tries. */
export type ConflictForecastScope = "local" | "localAndRemote" | "off";
/**
 * A branch that would not merge cleanly into HEAD. `branch` is a local branch's name, or a
 * remote-tracking branch's as `<remote>/<branch>` when `remote` is set. `files` are the conflicted
 * files, or the folder where Git names only that. `committer` and `date` (seconds since 1970)
 * belong to its last commit, so the page can say whose work it is; for a commit made on
 * github.com, where the committer is always GitHub, `committer` is its author.
 */
export type ConflictForecastEntry = {
  branch: string;
  remote: boolean;
  files: string[];
  committer: string;
  date: number;
};
export type OperationKind = "merge" | "rebase" | "cherry-pick" | "revert";
export type OperationState = { kind: OperationKind; id: string };
export type RepositoryState = {
  remotes: RemoteDetails[];
  pushDefault: string | null;
  branches: BranchDetails[];
  remoteBranches: RefDetails[];
  tags: RefDetails[];
  worktrees: WorktreeDetails[];
  head: string;
  operation: OperationState | null;
  conflicts: string[];
  /** How many paths have staged changes. */
  staged: number;
  /** The last destructive action that Undo can put back, if any. */
  undo?: SafetyUndo | null;
};
export type StashDetails = { ref: string; hash: string; message: string };
export type RebaseEntry = {
  hash: string;
  message: string;
  action: "pick" | "reword" | "squash" | "fixup" | "drop";
  /**
   * On the first commit of a squash group, the combined commit's message as the user edited it.
   * Without it Git combines the messages itself.
   */
  squashMessage?: string;
};
export type RebasePlan = { base: string; head: string; branch: string; entries: RebaseEntry[] };
/** A commit on the checked-out branch's first-parent line, as an edit of it finds it. */
export type EditPlan = {
  branch: string;
  /** HEAD when the plan was made. The edit is refused once the branch has moved on. */
  head: string;
  target: string;
  /** The target's whole message, without trailing newlines. */
  message: string;
  /** How many commits follow the target on the branch. Each of them gets a new ID. */
  later: number;
  /** A remote-tracking branch already contains the target, so sharing the edit needs a force push. */
  pushed: boolean;
};
/** An edit that adds the staged changes to the target commit. */
export type AmendPlan = EditPlan & { staged: StagedPlan };
/** What replaying commits would do, worked out without touching the work tree, index or refs. */
export type ReplayForecast = {
  /**
   * The first commit that would stop with conflicts, and its conflicted files, or the folder
   * where Git names only that. With `empty`, the first that would stop because nothing is left of
   * its change.
   */
  stop: { hash: string; subject: string; files: string[]; empty?: true } | null;
  /** How many commits would apply cleanly: all of them, or those before the stop. */
  replayed: number;
  /** Why nothing was tried: too many commits, or a Git older than 2.40. */
  skipped?: "limit" | "unsupported";
};
/**
 * Commits to replay onto `onto`. A rebase replays what `git rebase onto` would, merges included;
 * a pick or revert replays `commits` in order, using parent `mainline` (1-based) of a merge.
 */
export type ReplayForecastQuery =
  | { kind: "replayForecast"; mode: "rebase"; onto: string }
  | {
      kind: "replayForecast";
      mode: "pick" | "revert";
      onto: string;
      commits: string[];
      mainline?: number;
      /** Those of `commits` that fold into the one before them, where Git accepts an empty one. */
      folded?: string[];
    };
/** One hunk of the staged changes: where its lines are in HEAD's version and in the staged one. */
export type AbsorbHunk = {
  path: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
};
/**
 * Why a staged change stays staged: the file is added, deleted, renamed, binary, or changes its
 * mode or kind; its lines were last changed by a commit outside the branch's own unpushed ones,
 * or by more than one commit; or it adds lines with none around them to go by.
 */
export type AbsorbReason =
  | "added"
  | "deleted"
  | "renamed"
  | "binary"
  | "special"
  | "outside"
  | "several"
  | "noContext";
/** How the staged changes split into fixup commits, as Absorb Staged Changes shows it first. */
export type AbsorbPlan = {
  branch: string;
  /** HEAD when the plan was made. The absorb is refused once the branch has moved on. */
  head: string;
  /** A digest of the staged changes. The absorb is refused once they differ. */
  staged: string;
  /** The commits that get a fixup commit, oldest first, each with the hunks it gets. */
  targets: Array<{ hash: string; subject: string; hunks: AbsorbHunk[] }>;
  /** What stays staged: one hunk, or a whole file when `hunk` is null. */
  left: Array<{ path: string; hunk: AbsorbHunk | null; reason: AbsorbReason }>;
  /** The oldest target's parent, where a rebase squashing the fixups starts; null for a root. */
  base: string | null;
  /** Whether nothing else would be staged, unstaged or untracked, as that rebase needs. */
  clean: boolean;
};

/** A run of changed lines in a file, which a split can put in a part of its own. */
export type SplitHunk = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** The hunk's lines, each starting with `-` or `+`, up to `SPLIT_PREVIEW_LINES` of them. */
  lines: string[];
  /** How many more lines the hunk has than `lines` shows. */
  hidden: number;
};
/** A file the commit to split changes. */
export type SplitFile = {
  path: string;
  /** The path before a rename; the same as `path` otherwise. */
  from: string;
  status: "A" | "M" | "D" | "R";
  /**
   * Two or more hunks that may go to different parts, or null for a file that goes whole:
   * one added, deleted, renamed, binary, changing its mode or type, or with one hunk only.
   */
  hunks: SplitHunk[] | null;
};
export type SplitPlan = EditPlan & { files: SplitFile[] };
/**
 * Which part each file of a split plan goes to, by the file's index in the plan: one part for
 * the whole file, or one per hunk. Parts are numbered from 0.
 */
export type SplitAssignment = Array<number | number[]>;

/**
 * One entry of a commit's whole tree, as `git ls-tree -r` lists it: a file, an executable file,
 * a symbolic link (whose blob holds the target's path), or a submodule, which records a commit of
 * another repository and has no blob of its own.
 */
export type TreeEntry = {
  path: string;
  kind: "file" | "executable" | "symlink" | "submodule";
  /** The commit a submodule records. Only submodules carry it. */
  commit?: string;
};

/** The refs that hold a commit, and the tag it came after. */
export type ContainingRefs = {
  /**
   * The visible branches whose history contains the commit, spelt as in the branch list:
   * the checked-out branch first, then the other local ones, then `remotes/<remote>/<branch>`.
   */
  branches: string[];
  /** The tags whose history contains the commit, the earliest-dated first. */
  tags: RefDetails[];
  /** The nearest tag before the commit, from its first parent, or `null` when there is none. */
  follows: RefDetails | null;
};
/** A commit and its subject line. */
export type SubjectedCommit = { hash: string; subject: string };

/** A branch's commits whose change the checked-out commit already has, by patch ID. */
export type AppliedCommits = {
  /** The commits compared: HEAD's, `""` when HEAD has none yet, and the branch tip's. */
  head: string;
  tip: string;
  /**
   * Nothing was compared, and `applied` is empty: the branch has too many commits HEAD lacks, or
   * the clone was made without its files' contents and would have to fetch them.
   */
  skipped: boolean;
  /**
   * The branch's commits, newest first, whose patch HEAD's history already has. `equivalent` is
   * HEAD's commit with the same patch, or `null` in the rare case Git's own comparison and the
   * stable patch ID disagree.
   */
  applied: Array<{ hash: string; equivalent: SubjectedCommit | null }>;
};

/** What Find Equivalent Commit found for a commit. */
export type EquivalentCommit = {
  /** The commit is in HEAD's history itself, so nothing was looked for. */
  onHead: boolean;
  /** HEAD's newest commit with the same stable patch ID, or `null` when none has it. */
  equivalent: SubjectedCommit | null;
  /** Only the newest of the commits that could match were compared. */
  truncated: boolean;
};

/**
 * What a commit changed against its first parent, or against the empty tree for a commit without
 * parents: the files its details list. It also carries the start of the message after the
 * subject, for the hover card, as the same Git process reads both.
 */
export type CommitStats = {
  /** Diffed against the empty tree, possibly at the current shallow boundary. */
  parentless?: true;
  /** Files changed, binary ones included. */
  files: number;
  /** Lines added and deleted in text files. A binary file counts as a file with neither. */
  additions: number;
  deletions: number;
  /** The first lines of the message body, without the blank lines around it. */
  body: string;
  /** Whether the body goes on past `body`. */
  bodyCut: boolean;
};
/**
 * Which branches a `containingRefs` query may name: those the graph shows, under the same
 * remote and hidden-branch choices as the read of its commits.
 */
export type ContainingRefsScope = {
  showRemoteBranches: boolean;
  hiddenRemotes: string[];
  hiddenBranchPatterns?: string[];
  shownBranch?: string;
};

export type RepositoryQuery =
  | WorkflowQuery
  | HistoryQuery
  | { kind: "workingTree" }
  /** With `tag`, `branch` is a tag's name, for the preview of a tag label's history. */
  | { kind: "branchFocus"; branch: string; hashes: string[]; tag?: boolean }
  | ({ kind: "containingRefs"; hash: string } & ContainingRefsScope)
  /** The commits of `branch`, spelt as in the branch list, whose change HEAD already has. */
  | { kind: "appliedCommits"; branch: string }
  /** HEAD's commit with the same change as the commit `hash` names in full. */
  | { kind: "equivalentCommit"; hash: string }
  /** The change counts of the commits with these full IDs. */
  | { kind: "commitStats"; hashes: string[] }
  | { kind: "pushStatus" }
  /** Whether each worktree other than the one shown has uncommitted changes. */
  | { kind: "worktreeChanges" }
  | {
      kind: "conflictForecast";
      scope: ConflictForecastScope;
      /** Which remote-tracking branches the graph shows; the forecast leaves out the others. */
      showRemoteBranches?: boolean;
      hiddenRemotes?: string[];
      hiddenBranchPatterns?: string[];
    }
  | ReplayForecastQuery
  | { kind: "state" }
  | { kind: "stashes" }
  | {
      kind: "rebasePlan";
      base: string;
      autosquash?: boolean;
      /** Commits to squash into the oldest of them; they must be consecutive in the plan. */
      squash?: string[];
    }
  | { kind: "editPlan"; target: string }
  | { kind: "amendPlan"; target: string }
  | { kind: "splitPlan"; target: string }
  | { kind: "absorbPlan" }
  | { kind: "lease"; remote: string; branch: string }
  | { kind: "safetyNet" }
  /** Every file in the tree of the commit `hash` names, up to `TREE_LIMIT` of them. */
  | { kind: "tree"; hash: string }
  /** Check the signature of the commit `hash` names. */
  | { kind: "signature"; hash: string };

export type RepositoryQueryData =
  | WorkflowQueryData
  | HistoryQueryData
  | { kind: "workingTree"; files: WorkingTreeFile[] }
  | { kind: "branchFocus"; tip: string; direct: string[]; merged: string[] }
  | ({ kind: "containingRefs" } & ContainingRefs)
  | ({ kind: "appliedCommits" } & AppliedCommits)
  | ({ kind: "equivalentCommit"; hash: string } & EquivalentCommit)
  /** By commit ID. A commit Git does not have is left out. */
  | { kind: "commitStats"; stats: Record<string, CommitStats> }
  | { kind: "pushStatus"; unpushed: string[]; unpulled: string[] }
  | { kind: "worktreeChanges"; worktrees: WorktreeChange[] }
  | { kind: "conflictForecast"; conflicts: ConflictForecastEntry[] }
  | { kind: "replayForecast"; forecast: ReplayForecast }
  | { kind: "state"; state: RepositoryState }
  | { kind: "stashes"; stashes: StashDetails[] }
  | { kind: "rebasePlan"; plan: RebasePlan }
  | { kind: "editPlan"; plan: EditPlan }
  | { kind: "amendPlan"; plan: AmendPlan }
  | { kind: "splitPlan"; plan: SplitPlan }
  | { kind: "absorbPlan"; plan: AbsorbPlan }
  | { kind: "lease"; hash: string }
  | { kind: "safetyNet"; entries: SafetyNetEntry[] }
  /** `hash` is the full commit ID; `more` says the tree has entries beyond those listed. */
  | { kind: "tree"; hash: string; entries: TreeEntry[]; more: boolean }
  | { kind: "signature"; hash: string; check: SignatureCheck };

/** Everything the page can have Git do in a repository, and what it can have shown from one. */
export type RepositoryAction =
  | RefAction
  | WorkflowAction
  | HistoryAction
  | { kind: "viewWorkingTreeFile"; path: string; group: WorkingTreeGroup }
  | { kind: "addRemote"; name: string; url: string; fetch: boolean }
  | { kind: "editRemote"; name: string; fetchUrls: string[]; pushUrls: string[] }
  | { kind: "renameRemote"; name: string; newName: string }
  | { kind: "removeRemote"; name: string }
  | { kind: "pushDefault"; remote: string | null }
  | { kind: "setTracking"; branch: string; upstream: string | null }
  | { kind: "deleteRemoteRef"; remote: string; name: string; refType: "tag" }
  | {
      kind: "deleteRemoteRef";
      remote: string;
      name: string;
      refType: "branch";
      expectedRemoteHash: string;
    }
  | { kind: "saveStash"; message: string; includeUntracked: boolean }
  | {
      kind: "stash";
      operation: "inspect" | "apply" | "pop" | "drop";
      stash: StashDetails;
      reinstateIndex: boolean;
    }
  | { kind: "rebase"; branch: string; onto: string; expectedHead: string }
  | { kind: "interactiveRebase"; plan: RebasePlan }
  | { kind: "reword"; plan: EditPlan; message: string }
  | { kind: "amendCommit"; plan: AmendPlan }
  | { kind: "splitCommit"; plan: SplitPlan; messages: string[]; assignment: SplitAssignment }
  | { kind: "absorb"; plan: AbsorbPlan }
  | { kind: "recover"; operation: OperationState; resolution: "continue" | "abort" | "skip" }
  | { kind: "conflict"; path: string; operation: "open" | "stage" }
  | { kind: "addWorktree"; path: string; branch: string; newBranch: boolean; startPoint: string }
  | { kind: "removeWorktree"; path: string; expectedHead: string }
  | { kind: "openWorktree"; path: string }
  /** Open the work tree's own copy of `path`, relative to the repository's root. */
  | { kind: "viewCurrentFile"; path: string }
  /** Show a worktree's folder in the system's file manager. */
  | { kind: "revealWorktree"; path: string }
  | { kind: "undoSafetyNet"; id: string };
import type { RefAction } from "./actions.types";
import type { GitRef, SignatureCheck } from "./git.types";
import type { HistoryAction, HistoryQuery, HistoryQueryData, StagedPlan } from "./history.types";
import type { SafetyNetEntry, SafetyUndo } from "./safetyNet.types";
import type { WorkflowAction, WorkflowQuery, WorkflowQueryData } from "./workflow.types";
import type { WorkingTreeFile, WorkingTreeGroup } from "./workingTree.types";
