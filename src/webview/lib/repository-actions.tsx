import { batch, effect, signal } from "@preact/signals";
import type { ComponentChildren } from "preact";

import type {
  RepositoryAction,
  RepositoryQuery,
  RepositoryQueryData,
  RepositoryState
} from "@/backend/types";
import {
  closeDialog,
  openContentDialog,
  openErrorDialog,
  openFormDialog,
  openRunningDialog,
  refresh
} from "@/webview/lib/actions";
import { startAction } from "@/webview/lib/remote-actions";
import { rpcClient, type RpcCall } from "@/webview/lib/rpc-client";
import { dialog, headBranch, selectedRepo } from "@/webview/lib/stores";
import { requestWorktreeChanges } from "@/webview/lib/worktrees";
import type { DialogState } from "@/webview/types";
import { sameData } from "@/webview/utils/sameData";

// Every `git.query` the page makes starts and ends here. There are three kinds of read:
// panel reads, owned by a component that disposes them; the one read of the repository state
// shown around the graph; and the one read a loading dialog waits for. This module is in import
// cycles with `actions.ts` and `remote-actions.tsx`, so its top level only creates stores and
// watches two stores of `stores.ts`; nothing imported from the cycle runs before a call.

/** The selected repository's refs, remotes and operation, or `null` while none is loaded. */
export const repositoryState = signal<RepositoryState | null>(null);
/** Why the last load of `repositoryState` failed, or `null`. */
export const repositoryStateError = signal<string | null>(null);
/** Bumped by whoever changed the repository, so panels read their data again. */
export const repositoryRevision = signal(0);
/**
 * Bumped instead when only files in the work tree changed: panels showing what files decide read
 * again, and those showing what refs and history decide stay as they are.
 */
export const workTreeRevision = signal(0);
/**
 * Bumped instead after work in a repository that the graph shown cannot hold: what lists or shows
 * other repositories reads again, and nothing about the one shown does.
 */
export const workspaceRevision = signal(0);

/** The `repositoryRevision` at which a read that follows no other last failed. */
let failedAt: number | undefined;

/**
 * Note that a read made at `revision` failed, for a read that is made again only once
 * `repositoryRevision` has moved on. A change to files alone does not move it, so the next
 * refresh has to read everything.
 */
export function noteFailedRead(revision: number): void {
  failedAt = revision;
}

/** Whether a read noted by `noteFailedRead` has failed since the last refresh of everything. */
export function readFailedSinceRefresh(): boolean {
  return failedAt === repositoryRevision.peek();
}

/** The read of `repositoryState` under way. */
let stateRead:
  | {
      call: RpcCall;
      /** Only files in the work tree are said to have changed since the state shown. */
      filesOnly: boolean;
    }
  | undefined;
/** The read that the loading dialog `owner` waits for. Anything else showing abandons it. */
let dialogRead: { call: RpcCall; repo: string; owner: DialogState | null } | undefined;

function dropStateRead() {
  stateRead?.call.drop();
  stateRead = undefined;
}

function dropDialogRead() {
  dialogRead?.call.drop();
  dialogRead = undefined;
}

// Closing or replacing the loading dialog, or moving to another repository, gives up its read.
// Both stores are read on every run so the watch never loses them.
effect(() => {
  const shown = dialog.value;
  const repo = selectedRepo.value;
  if (dialogRead !== undefined && (dialogRead.owner !== shown || dialogRead.repo !== repo)) {
    dropDialogRead();
  }
});

/** Actions that open nothing: the result shows in an editor, or only a failure is reported. */
function runsInBackground(action: RepositoryAction) {
  switch (action.kind) {
    case "viewWorkingTreeFile":
    case "previewFileRestore":
    case "viewRangeFile":
    case "viewHistoricalFile":
    case "viewCurrentFile":
    case "viewCommitChanges":
    case "viewLineChanges":
    case "viewRangeChanges":
      return true;
    default:
      return false;
  }
}

/** Actions that may run in a repository other than the one shown, such as a submodule's parent. */
function reachesOtherRepo(action: RepositoryAction) {
  switch (action.kind) {
    case "viewRangeFile":
    case "viewRangeChanges":
    case "viewHistoricalFile":
    case "submodule":
    case "submodulePointer":
      return true;
    default:
      return false;
  }
}

/** Confirmations for these start on Cancel, since the action discards or rewrites something. */
function isDestructive(action: RepositoryAction) {
  switch (action.kind) {
    case "removeRemote":
    case "removeWorktree":
    case "deleteRemoteRef":
    case "cleanup":
    case "rebase":
      return true;
    case "stash":
      return action.operation === "drop";
    case "recover":
      return action.resolution !== "continue";
    case "bisectMark":
      return action.mark === "reset";
    default:
      return false;
  }
}

/**
 * Read repository details for a component that stays on screen. `receive` hears the answer
 * once, unless the user has moved to another repository by then and the read is not
 * `detached`. The returned function gives the read up while it is still waiting.
 */
export function requestPanelQuery(
  query: RepositoryQuery,
  receive: (data: RepositoryQueryData | null, error: string | null) => void,
  repo = selectedRepo.value,
  detached = false
): () => void {
  if (repo === undefined) {
    return () => {};
  }
  const shownRepo = selectedRepo.value;
  const read = rpcClient.call("git.query", { repo, query }, ({ result, error }) => {
    // `repo` may not be the one on screen; what matters is whether the user has moved on.
    if (detached || selectedRepo.value === shownRepo) {
      receive(result, error?.message ?? null);
    }
  });
  return read.drop;
}

/**
 * The checked-out branch's name for a sentence, or `HEAD` while it is detached. The repository
 * state names it, but that is read apart from the graph and can arrive after the graph is
 * drawn. Until it does, the branch list the graph was drawn from names the branch, so nothing
 * in the graph says `HEAD` for a moment first.
 */
export function checkedOutName(): string {
  return repositoryState.value?.head || headBranch.value || "HEAD";
}

/** Forget the loaded state, as when another repository is selected. */
export function resetRepositoryState(): void {
  dropStateRead();
  batch(() => {
    repositoryStateError.value = null;
    repositoryState.value = null;
  });
}

function readState(filesOnly: boolean) {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  dropStateRead();
  const call = rpcClient.call(
    "git.query",
    { repo, query: { kind: "state" } },
    ({ result, error }) => {
      stateRead = undefined;
      if (repo === selectedRepo.value) {
        receiveState(result, error?.message ?? null, filesOnly);
      }
    }
  );
  stateRead = { call, filesOnly };
}

/** Load the selected repository's state again. What is shown stays until the answer. */
export function requestRepositoryState(): void {
  readState(false);
}

/**
 * Load the state again after a change to files in the work tree only. Should the answer show that
 * more has changed, as when the editor was told not to watch the Git directory, everything is
 * read again. When this read takes the place of one still under way that expected any change,
 * whoever asked for that one has asked for the rest too.
 */
export function requestStateAfterFileChange(): void {
  readState(stateRead?.filesOnly ?? true);
}

/** Whether two states of a repository differ in more than files in the work tree can change. */
function moreThanFilesDiffer(a: RepositoryState, b: RepositoryState) {
  const files = { conflicts: [], staged: 0 };
  return !sameData({ ...a, ...files }, { ...b, ...files });
}

/**
 * Read repository details behind a loading dialog, then close it and hand the data to
 * `callback`, which usually opens the next dialog. Only the selected repository can be read.
 * `opening` names that next dialog, for a read that plans an action: when the plan is refused,
 * the reason is shown under that name, and not as a repository that could not be loaded.
 */
export function requestRepositoryQuery(
  query: RepositoryQuery,
  callback: (data: RepositoryQueryData) => void,
  repo = selectedRepo.value,
  opening?: string
): void {
  if (repo === undefined || repo !== selectedRepo.value) {
    return;
  }
  // Only one loading dialog can show, so an earlier read is over. Cancelling it here, and not
  // only through the watch, keeps the cancel even when the caller is inside a batch.
  dropDialogRead();
  openRunningDialog(window.l10n.loadingRepository);
  const owner = dialog.value;
  const call = rpcClient.call("git.query", { repo, query }, ({ result, error }) => {
    dialogRead = undefined;
    // The watch gives the read up in both cases, but not before the end of a batch.
    if (repo !== selectedRepo.value || owner !== dialog.value) {
      return;
    }
    if (error !== null) {
      openErrorDialog(opening ?? window.l10n.unableToLoadRepository, error.message);
      return;
    }
    closeDialog();
    callback(result);
  });
  dialogRead = { call, repo, owner };
}

/** Show the state that was read, or why it could not be. */
function receiveState(data: RepositoryQueryData | null, error: string | null, filesOnly: boolean) {
  const state = data?.kind === "state" ? data.state : null;
  const shown = repositoryState.peek();
  batch(() => {
    repositoryStateError.value = error;
    if (state === null) {
      // A read that failed leaves what was read before on show, under the error: one passing
      // failure must not empty the Branches pane. A new repository starts from nothing anyway.
      if (error === null) {
        repositoryState.value = null;
      }
    } else if (shown === null || !sameData(shown, state)) {
      // A refresh that changed nothing keeps the object, so nothing drawn from it is redrawn.
      repositoryState.value = state;
    }
  });
  if (filesOnly && state !== null && shown !== null && moreThanFilesDiffer(shown, state)) {
    // The state this asks for again brings the check of the other worktrees with it.
    refresh();
    return;
  }
  // Changes in other worktrees are checked apart, so a slow folder never holds up the state.
  requestWorktreeChanges(repositoryState.peek());
}

/**
 * Run a Git action through Git Activity, in the selected repository unless `repo` says.
 * `onComplete` hears how it ended before the running dialog closes; a dialog it opens stays.
 */
export function sendRepositoryAction(
  action: RepositoryAction,
  repo = selectedRepo.value,
  onComplete?: (error: string | null) => void
): void {
  if (repo === undefined) {
    return;
  }
  startAction(action, repo, {
    background: runsInBackground(action),
    otherRepo: reachesOtherRepo(action),
    ...(onComplete === undefined ? {} : { onComplete })
  });
}

/** Ask before running `action`. The repository is fixed now, not when the user confirms. */
export function confirmRepositoryAction(
  message: ComponentChildren,
  actionLabel: string,
  action: RepositoryAction,
  repo = selectedRepo.value
): void {
  openFormDialog({
    message,
    inputs: [],
    action: actionLabel,
    source: null,
    destructive: isDestructive(action),
    onSubmit: () => {
      if (repo !== undefined) {
        sendRepositoryAction(action, repo);
      }
    }
  });
}

/** Load the selected repository's state, then show what `render` makes of it in a dialog. */
export function openRepositoryManager(
  title: string,
  render: (state: RepositoryState, repo: string) => ComponentChildren
): void {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  requestRepositoryQuery(
    { kind: "state" },
    (data) => {
      if (data.kind === "state") {
        openContentDialog(title, render(data.state, repo));
      }
    },
    repo
  );
}
