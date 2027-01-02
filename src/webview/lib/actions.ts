import { batch } from "@preact/signals";
import type { ComponentChildren } from "preact";

import type { GitFileChange } from "@/backend/types";
import { cleanPatterns } from "@/shared/branchPatterns";
import { remoteForRef } from "@/shared/remotes";
import type {
  BranchSort,
  GitRepoState,
  OptionalColumn,
  RpcMethodMap,
  WebviewConfig
} from "@/types";
import { SHOW_ALL_BRANCHES, UNCOMMITTED_CHANGES } from "@/webview/constants";
import { captureFocus, restoreFocus } from "@/webview/lib/focus";
import {
  enterNavigation,
  historyOffset,
  leaveNavigation,
  restoreGraphPreferences
} from "@/webview/lib/navigation";
import { receiveBranches } from "@/webview/lib/receive-branches";
import { receiveCommits } from "@/webview/lib/receive-commits";
import {
  repositoryRevision,
  repositoryState,
  repositoryStateError,
  requestRepositoryState,
  requestStateAfterFileChange,
  resetRepositoryState,
  sendRepositoryAction,
  workTreeRevision
} from "@/webview/lib/repository-actions";
import { rpcClient, type RpcCall } from "@/webview/lib/rpc-client";
import {
  branchDisplay,
  branchFocusTarget,
  branchList,
  commitDetails,
  commitHead,
  commitList,
  contextMenu,
  dialog,
  displayedBranch,
  expandedCommit,
  focusDimming,
  focusPaused,
  graphErrors,
  headBranch,
  hiddenBranchPatterns,
  hiddenColumns,
  hiddenRemotes,
  maxCommits,
  moreCommitsAvailable,
  pinnedBranches,
  remoteVisibilityKey,
  repoStates,
  selectedBranch,
  selectedRepo,
  showRemoteBranch,
  uncommittedChanges
} from "@/webview/lib/stores";
import { branchPatternScope, graphVisibilityKey } from "@/webview/lib/stores/hidden-branches.store";
import { refsReadFailed } from "@/webview/lib/use-repository-query";
import { getWebviewConfig, updateWebviewConfig } from "@/webview/lib/webview-config";
import type {
  BranchDisplay,
  CommitBranchType,
  ContextMenuEntry,
  DialogBody,
  DialogInput,
  DialogValues,
  FocusDimming
} from "@/webview/types";
import { hiddenColumnsOf } from "@/webview/utils/columns";

// This module sits in import cycles with the panels that call it back, so its top level holds
// plain counters only. Every imported binding is used inside the functions below.

/** Last token handed to a dialog. The Dialog keys its panel by it, so each opening is fresh. */
let dialogCount = 0;

/* Graph reads */

/**
 * The reads behind the graph that still wait for an answer. A newer one takes the place of the
 * older, as does choosing another repository.
 */
type GraphRead = "git.branches" | "git.commits" | "git.commitDetails";
const graphReads = new Map<GraphRead, RpcCall>();

function dropGraphRead(method: GraphRead) {
  graphReads.get(method)?.drop();
  graphReads.delete(method);
}

/** Read `method` for the selected repository, instead of any earlier read of the same kind. */
function readGraph<M extends GraphRead>(
  method: M,
  params: RpcMethodMap[M]["params"],
  receive: (result: RpcMethodMap[M]["result"]) => void,
  fail: (reason: string) => void
) {
  dropGraphRead(method);
  const call = rpcClient.call(method, params, ({ result, error }) => {
    graphReads.delete(method);
    if (params.repo !== selectedRepo.value) {
      return;
    }
    if (error === null) {
      receive(result);
    } else {
      fail(error.message);
    }
  });
  graphReads.set(method, call);
}

function setGraphError(read: keyof typeof graphErrors.value, error: string | undefined) {
  if (graphErrors.value[read] !== error) {
    graphErrors.value = { ...graphErrors.value, [read]: error };
  }
}

function requestBranches(repo: string) {
  setGraphError("branches", undefined);
  const key = remoteVisibilityKey();
  readGraph(
    "git.branches",
    {
      repo,
      showRemoteBranches: showRemoteBranch.value,
      hiddenRemotes: hiddenRemotes.value
    },
    (list) => {
      // A list made for other remotes than those chosen now would bring hidden ones back.
      if (key === remoteVisibilityKey()) {
        receiveBranches(repo, list);
      }
    },
    (reason) => setGraphError("branches", reason)
  );
}

/** Ask for the rows of the displayed branch, as many as `maxCommits` allows. */
function requestCommits(repo: string) {
  setGraphError("commits", undefined);
  const branchName = displayedBranch();
  const key = graphVisibilityKey();
  readGraph(
    "git.commits",
    {
      repo,
      branchName,
      maxCommits: maxCommits.value,
      showRemoteBranches: showRemoteBranch.value,
      hiddenRemotes: hiddenRemotes.value,
      ...branchPatternScope()
    },
    (page) => {
      // Rows for another branch, or another choice of remotes or hidden branches, are not these.
      if (branchName === displayedBranch() && key === graphVisibilityKey()) {
        receiveCommits(page);
      }
    },
    (reason) => setGraphError("commits", reason)
  );
}

function detailsFailed(reason: string | null) {
  closeCommitDetails();
  openErrorDialog(window.l10n.unableToLoadCommitDetails, reason);
}

/** Ask for the details of a commit. Those shown stay until the answer. */
function requestDetails(repo: string, commitHash: string) {
  // Opening another row or closing the details drops this read, so its answer is the open row's.
  readGraph(
    "git.commitDetails",
    { repo, commitHash },
    ({ commitDetails: details }) => {
      if (details === null) {
        detailsFailed(null);
      } else {
        commitDetails.value = details;
      }
    },
    detailsFailed
  );
}

/** Drop the loaded rows and anything waiting for them, back to a first page. */
function forgetHistory() {
  dropGraphRead("git.commits");
  batch(() => {
    setGraphError("commits", undefined);
    commitList.value = undefined;
    commitHead.value = null;
    moreCommitsAvailable.value = false;
    uncommittedChanges.value = 0;
    maxCommits.value = getWebviewConfig().initialLoadCommits;
    closeCommitDetails();
  });
}

/**
 * After a selection or mode change: reload what a revealed remote or missing rows call for,
 * and the rows when the change lets a pattern-hidden branch in or out (`graphKey` is the
 * rows' key before it), then keep the view preferences in step.
 */
function reloadForChoice(revealed: boolean, graphKey: string) {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  if (revealed) {
    requestBranches(repo);
  }
  if (revealed || commitList.value === undefined || graphVisibilityKey() !== graphKey) {
    requestCommits(repo);
  }
  leaveNavigation(repo);
}

/* Remote visibility */

/** Hidden remotes form a set: kept sorted and without repeats, whoever wrote them. */
function asRemoteSet(names: ReadonlyArray<string>) {
  return [...new Set(names)].toSorted();
}

/** The remote a branch belongs to, or `undefined` for a local branch or `*`. */
function remoteOfBranch(branch: string) {
  const prefix = "remotes/";
  if (!branch.startsWith(prefix)) {
    return undefined;
  }
  const known = repositoryState.value?.remotes.map((remote) => remote.name) ?? [];
  return remoteForRef(branch.slice(prefix.length), [...known, ...hiddenRemotes.value]);
}

/** Write fields of one repository's record, leaving the other records as they are. */
function patchRepoState(repo: string, fields: Partial<GitRepoState>) {
  const states = repoStates.value;
  repoStates.value = { ...states, [repo]: { columnWidths: null, ...states[repo], ...fields } };
}

/** Write fields of one repository's record, and have the host remember them. */
function saveRepoState(repo: string, state: Partial<GitRepoState>) {
  patchRepoState(repo, state);
  rpcClient.call("repo.save", { repo, state });
}

function saveHiddenRemotes(repo: string, names: ReadonlyArray<string>) {
  const hidden = asRemoteSet(names);
  saveRepoState(repo, { hiddenRemotes: hidden });
}

/**
 * Make a remote branch visible before it is chosen: remotes on, and its own remote off the
 * hidden list. Says whether anything had to change.
 */
function revealBranch(branch: string) {
  const remote = remoteOfBranch(branch);
  if (remote === undefined) {
    return false;
  }
  const hidden = hiddenRemotes.value;
  const wasHidden = hidden.includes(remote);
  if (!wasHidden && showRemoteBranch.value) {
    return false;
  }
  const repo = selectedRepo.value;
  batch(() => {
    showRemoteBranch.value = true;
    if (wasHidden && repo !== undefined) {
      saveHiddenRemotes(
        repo,
        hidden.filter((name) => name !== remote)
      );
    }
  });
  return true;
}

/**
 * The store half of a visibility change, for the caller's batch: back to the first history
 * page, and away from a remote branch that can no longer be shown. Rows stay until the reply.
 */
function applyVisibility() {
  historyOffset.value = 0;
  const branch = selectedBranch.value;
  const remote = branch === undefined ? undefined : remoteOfBranch(branch);
  if (remote !== undefined && (!showRemoteBranch.value || hiddenRemotes.value.includes(remote))) {
    selectedBranch.value = SHOW_ALL_BRANCHES;
    focusPaused.value = false;
  }
}

/** The message half of a visibility change: reload both lists and save the preferences. */
function reloadForVisibility() {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  requestBranches(repo);
  if (selectedBranch.value !== undefined) {
    requestCommits(repo);
  }
  leaveNavigation(repo);
}

/* Dialogs */

function showDialog(body: DialogBody) {
  // Remember the control in use before the dialog takes focus.
  captureFocus();
  batch(() => {
    contextMenu.value = null;
    dialog.value = { ...body, token: ++dialogCount };
  });
}

/* Exports */

/** Show another repository, starting from its own saved view. */
export function selectRepo(repo: string): void {
  const previous = selectedRepo.value;
  if (repo === previous) {
    return;
  }
  leaveNavigation(previous);
  batch(() => {
    selectedRepo.value = repo;
    enterNavigation(repo);
    branchList.value = undefined;
    headBranch.value = null;
    selectedBranch.value = undefined;
    forgetHistory();
    resetRepositoryState();
    graphErrors.value = {};
    contextMenu.value = null;
    dialog.value = null;
  });
  restoreFocus();
  rpcClient.call("repo.open", { repo }, ({ result }) => {
    if (result !== null) {
      receiveRepoState(repo, result);
    }
  });
  requestBranches(repo);
  requestRepositoryState();
}

/** Choose the branch the graph filters to or emphasises, or `*` for all of them. */
export function selectBranch(branch: CommitBranchType): void {
  const graphKey = graphVisibilityKey();
  const revealed = revealBranch(branch);
  if (!revealed && branch === selectedBranch.value) {
    return;
  }
  const shownBefore = displayedBranch();
  batch(() => {
    selectedBranch.value = branch;
    if (branch === SHOW_ALL_BRANCHES) {
      focusPaused.value = false;
    }
    if (displayedBranch() !== shownBefore) {
      forgetHistory();
    }
  });
  reloadForChoice(revealed, graphKey);
}

/** Switch between filtering to the branch and emphasising it in the whole graph. */
export function setBranchDisplay(value: BranchDisplay): void {
  if (value === branchDisplay.value) {
    return;
  }
  const graphKey = graphVisibilityKey();
  const shownBefore = displayedBranch();
  batch(() => {
    branchDisplay.value = value;
    focusPaused.value = false;
    // Emphasis needs a branch: fall back to HEAD, then to the first branch listed.
    if (value !== "filter" && selectedBranch.value === SHOW_ALL_BRANCHES) {
      selectedBranch.value = headBranch.value ?? branchList.value?.[0] ?? SHOW_ALL_BRANCHES;
    }
    if (displayedBranch() !== shownBefore) {
      forgetHistory();
    }
  });
  const repo = selectedRepo.value;
  if (
    repo !== undefined &&
    selectedBranch.value !== undefined &&
    (commitList.value === undefined || graphVisibilityKey() !== graphKey)
  ) {
    requestCommits(repo);
  }
  leaveNavigation(repo);
}

/** Emphasise a branch in the full graph. Git is not asked to do anything. */
export function focusBranchInGraph(branch: string): void {
  const graphKey = graphVisibilityKey();
  const revealed = revealBranch(branch);
  const shownBefore = displayedBranch();
  batch(() => {
    if (branchDisplay.value === "filter") {
      branchDisplay.value = "focus";
    }
    selectedBranch.value = branch;
    focusPaused.value = false;
    if (displayedBranch() !== shownBefore) {
      forgetHistory();
    }
  });
  reloadForChoice(revealed, graphKey);
}

/** Pause or resume the emphasis, keeping its target. */
export function toggleBranchFocus(): void {
  if (branchFocusTarget.value === undefined) {
    return;
  }
  focusPaused.value = !focusPaused.value;
  leaveNavigation(selectedRepo.value);
}

export function setFocusDimming(value: FocusDimming): void {
  focusDimming.value = value;
  leaveNavigation(selectedRepo.value);
}

/** Keep widths in memory while a boundary moves. The array itself is stored. */
export function setColumnWidths(widths: Array<number>): void {
  const repo = selectedRepo.value;
  if (repo !== undefined) {
    patchRepoState(repo, { columnWidths: widths });
  }
}

/** Keep widths in memory and have the extension store them. */
export function saveColumnWidths(widths: Array<number>): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  saveRepoState(repo, { columnWidths: widths });
}

/**
 * Hide exactly the `columns` named, in the selected repository, and have the extension store the
 * choice. Their widths stay stored, so a column shown again comes back as wide as it was.
 */
export function setHiddenColumns(columns: ReadonlyArray<OptionalColumn>): void {
  const repo = selectedRepo.value;
  const hidden = hiddenColumnsOf(columns);
  if (repo === undefined || hidden.join() === hiddenColumns.value.join()) {
    return;
  }
  saveRepoState(repo, { hiddenColumns: hidden });
}

/** Show or hide one column of the commit table, keeping the others as they are. */
export function setColumnShown(column: OptionalColumn, shown: boolean): void {
  const others = hiddenColumns.value.filter((name) => name !== column);
  setHiddenColumns(shown ? others : [...others, column]);
}

/** The global remotes switch. Each remote's own choice is kept while it is off. */
export function setShowRemoteBranch(value: boolean): void {
  if (value === showRemoteBranch.value) {
    return;
  }
  batch(() => {
    showRemoteBranch.value = value;
    applyVisibility();
  });
  reloadForVisibility();
}

/**
 * Take the host's stored record for a repository. Choices made on the page since it was
 * sent win, apart from the hidden remotes. Stored hidden-branch patterns apply when the page has
 * set none of its own.
 */
export function receiveRepoState(repo: string, state: GitRepoState): void {
  const current = repoStates.value[repo];
  const hidden = asRemoteSet(state.hiddenRemotes ?? []);
  const newPreferences =
    current?.graphPreferences === undefined && state.graphPreferences !== undefined;
  const hiddenChanged =
    JSON.stringify(asRemoteSet(current?.hiddenRemotes ?? [])) !== JSON.stringify(hidden);
  const record = { ...state, ...current, hiddenRemotes: hidden };
  const patternsChanged =
    JSON.stringify(current?.hiddenBranchPatterns ?? []) !==
    JSON.stringify(record.hiddenBranchPatterns ?? []);
  const affectsView =
    repo === selectedRepo.value && (newPreferences || hiddenChanged || patternsChanged);

  batch(() => {
    repoStates.value = { ...repoStates.value, [repo]: record };
    if (!affectsView) {
      return;
    }
    // Before the branch list arrives nothing has been chosen yet, so the saved view applies.
    if (newPreferences && selectedBranch.value === undefined) {
      restoreGraphPreferences(repo);
    }
    applyVisibility();
  });
  if (affectsView) {
    reloadForVisibility();
  }
}

/** Pin a local branch to the top of the Branches pane, or unpin it. */
export function setBranchPinned(branch: string, pinned: boolean): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  const others = pinnedBranches.value.filter((name) => name !== branch);
  const names = pinned ? [...others, branch] : others;
  saveRepoState(repo, { pinnedBranches: names });
}

/** Order the Branches pane's local branches by name or by most recent commit. */
export function setBranchSort(sort: BranchSort): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  saveRepoState(repo, { branchSort: sort });
}

/** Show or hide one remote's branches in the selected repository. */
export function setRemoteVisible(remote: string, visible: boolean): void {
  const hidden = hiddenRemotes.value;
  const isHidden = hidden.includes(remote);
  if (visible ? !isHidden && showRemoteBranch.value : isHidden) {
    return;
  }
  const repo = selectedRepo.value;
  batch(() => {
    if (repo !== undefined) {
      saveHiddenRemotes(
        repo,
        visible ? hidden.filter((name) => name !== remote) : [...hidden, remote]
      );
    }
    if (visible) {
      showRemoteBranch.value = true;
    }
    applyVisibility();
  });
  reloadForVisibility();
}

/**
 * Hide the selected repository's branches whose names match `patterns`, one glob each, in place
 * of those hidden so far. Blank and repeated patterns are dropped; none shows every branch.
 * The chosen branch stays chosen, and shown.
 */
export function setHiddenBranchPatterns(patterns: ReadonlyArray<string>): void {
  const repo = selectedRepo.value;
  const clean = cleanPatterns(patterns);
  if (repo === undefined || JSON.stringify(clean) === JSON.stringify(hiddenBranchPatterns.value)) {
    return;
  }
  batch(() => {
    saveRepoState(repo, { hiddenBranchPatterns: clean });
    historyOffset.value = 0;
  });
  if (selectedBranch.value !== undefined) {
    requestCommits(repo);
  }
}

/** Ask for one more page of rows. Nothing happens while no rows can be asked for. */
export function loadMoreCommits(): void {
  const repo = selectedRepo.value;
  if (repo === undefined || selectedBranch.value === undefined) {
    return;
  }
  maxCommits.value += getWebviewConfig().loadMoreCommits;
  requestCommits(repo);
}

/** Take settings changed while the page is open, then reload with them. */
export function applyWebviewConfig(config: WebviewConfig): void {
  if (!updateWebviewConfig(config)) {
    return;
  }
  maxCommits.value = Math.max(maxCommits.value, config.initialLoadCommits);
  refresh();
  // The extension picks the date in the details by a setting too.
  const repo = selectedRepo.value;
  const open = expandedCommit.value;
  if (repo !== undefined && open !== null && open !== UNCOMMITTED_CHANGES) {
    requestDetails(repo, open);
  }
}

/** Reload everything shown for the selected repository, keeping the rows until replies come. */
export function refresh(): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  repositoryRevision.value++;
  requestBranches(repo);
  requestRepositoryState();
  if (selectedBranch.value !== undefined) {
    requestCommits(repo);
  }
}

/**
 * Reload what a change to files in the work tree can show in: the rows with their uncommitted
 * changes, the state, and the panels that show files. Everything is reloaded instead while part
 * of it has not been read yet or could not be, so that a failed read is tried again.
 */
export function refreshFiles(): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  const errors = graphErrors.value;
  if (
    selectedBranch.value === undefined ||
    commitList.value === undefined ||
    errors.branches !== undefined ||
    errors.commits !== undefined ||
    repositoryState.value === null ||
    repositoryStateError.value !== null ||
    refsReadFailed()
  ) {
    refresh();
    return;
  }
  workTreeRevision.value++;
  requestStateAfterFileChange();
  requestCommits(repo);
}

export function closeCommitDetails(): void {
  dropGraphRead("git.commitDetails");
  batch(() => {
    expandedCommit.value = null;
    commitDetails.value = null;
  });
}

/** Open a row's details, or close them when that row is the one open. */
export function toggleCommitDetails(hash: string): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  if (hash === expandedCommit.value) {
    closeCommitDetails();
    return;
  }
  dropGraphRead("git.commitDetails");
  batch(() => {
    expandedCommit.value = hash;
    commitDetails.value = null;
  });
  // The uncommitted row's panel loads its own data.
  if (hash !== UNCOMMITTED_CHANGES) {
    requestDetails(repo, hash);
  }
}

/**
 * Open a menu for the element that handled `event`. A menu opened from the keyboard hangs
 * below that element; one opened with the pointer appears at the pointer.
 */
export function openContextMenu(
  event: MouseEvent,
  source: string,
  entries: Array<ContextMenuEntry>
): void {
  event.preventDefault();
  event.stopPropagation();
  captureFocus(event.target);

  // Enter or Space clicks with a count of 0; the menu key reports the viewport origin.
  const fromKeyboard =
    event.type === "click" ? event.detail === 0 : event.clientX === 0 && event.clientY === 0;
  const owner = event.currentTarget;
  let x = event.clientX;
  let y = event.clientY;
  if (fromKeyboard && owner instanceof Element) {
    const box = owner.getBoundingClientRect();
    x = box.left;
    y = box.bottom;
  }
  contextMenu.value = { x, y, entries, source };
}

export function closeContextMenu(): void {
  contextMenu.value = null;
  restoreFocus();
}

export function closeDialog(): void {
  dialog.value = null;
  restoreFocus();
}

export function openContentDialog(
  message: string,
  content: ComponentChildren,
  wide: boolean = false
): void {
  showDialog({ kind: "content", message, content, wide });
}

/**
 * Ask for values, or for a yes or no when `inputs` is empty. The answer is dropped, and the
 * dialog closed, when another repository was selected in the meantime.
 */
export function openFormDialog<const T extends ReadonlyArray<DialogInput>>(options: {
  message: ComponentChildren;
  inputs: T;
  action: string;
  source: string | null;
  onSubmit: (values: DialogValues<T>) => void;
  destructive?: boolean;
}): void {
  const repo = selectedRepo.value;
  const { onSubmit } = options;
  showDialog({
    kind: "form",
    message: options.message,
    inputs: [...options.inputs],
    action: options.action,
    destructive: options.destructive ?? false,
    onSubmit: (values) => {
      if (selectedRepo.value !== repo) {
        closeDialog();
        return;
      }
      onSubmit(values as unknown as DialogValues<T>);
    },
    source: options.source
  });
}

export function openErrorDialog(message: string, reason: string | null = null): void {
  showDialog({ kind: "error", message, reason });
}

export function openRunningDialog(
  message: string,
  context?: { detail: string; started: number; onCancel?: () => void } | undefined
): void {
  showDialog({ kind: "running", message, ...context });
}

/** Open every file the commit changes, against its first parent, in one multi-file diff editor. */
export function openAllCommitChanges(commitHash: string): void {
  sendRepositoryAction({ kind: "viewCommitChanges", hash: commitHash });
}

export function viewDiff(commitHash: string, file: GitFileChange): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  const { oldFilePath, newFilePath, type } = file;
  rpcClient.call("diff.open", { repo, commitHash, oldFilePath, newFilePath, type }, ({ error }) => {
    if (error !== null) {
      openErrorDialog(window.l10n.unableToViewDiff);
    }
  });
}
