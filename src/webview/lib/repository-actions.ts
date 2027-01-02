import type { ComponentChildren } from "preact";

import type { GitFileChange, RepositoryAction } from "@/backend/types";
import type { LocalizedStrings } from "@/strings/webview";
import { refresh } from "@/webview/lib/actions";
import {
  type ActivityEntry,
  beginActivity,
  finishActivity,
  reportUnseenFailure
} from "@/webview/lib/activity";
import {
  closeDialog,
  openErrorDialog,
  openFormDialog,
  openRunningDialog
} from "@/webview/lib/dialogs";
import { workspaceRevision } from "@/webview/lib/repository-state";
import { type RpcCall, rpcClient } from "@/webview/lib/rpc-client";
import { dialog, selectedRepo } from "@/webview/lib/stores";
import type { DialogState } from "@/webview/types";

// Every `git.action` the page asks for starts and ends here.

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

export type ActionOptions = {
  /** Show no running dialog. */
  background?: boolean;
  /** The action may run in a repository other than the one shown. */
  otherRepo?: boolean;
  /** Whether the action changes its repository: by default, unless it runs in the background. */
  mutates?: boolean;
  /** Hears how the action ended, before its running dialog closes. */
  onComplete?: (error: string | null) => void;
};

/** An action that Git is running, and what was on screen when it was started. */
type Running = {
  action: RepositoryAction;
  repo: string;
  entry: ActivityEntry;
  /** The running dialog or, for an action in the background, whatever showed then. */
  dialog: DialogState | null;
  viewRepo: string;
  options: ActionOptions;
};

/** The string that titles the error dialog when an action of its own name fails. */
const failureTitles: Partial<Record<RepositoryAction["kind"], keyof LocalizedStrings>> = {
  addTag: "unableToAddTag",
  checkoutBranch: "unableToCheckoutBranch",
  checkoutCommit: "unableToCheckoutCommit",
  cherrypickCommit: "unableToCherryPick",
  createBranch: "unableToCreateBranch",
  deleteBranch: "unableToDeleteBranch",
  deleteTag: "unableToDeleteTag",
  mergeBranch: "unableToMergeBranch",
  mergeCommit: "unableToMergeCommit",
  pushTag: "unableToPushTag",
  fetchRemote: "unableToFetch",
  renameBranch: "unableToRenameBranch",
  resetToCommit: "unableToReset",
  revertCommit: "unableToRevert"
};

/** Whether the action talks to a remote, which can stall; local actions always finish. */
function usesNetwork(action: RepositoryAction) {
  switch (action.kind) {
    case "fetchRemote":
    case "pushTag":
    case "fetch":
    case "deleteRemoteRef":
      return true;
    case "checkoutBranch":
      return action.remoteBranch !== null && action.fetch === true;
    case "submodule":
      // Updating a submodule clones or fetches it first.
      return action.operation !== "sync";
    case "addRemote":
      return action.fetch;
    case "sync":
      return action.operation === "push";
    default:
      return false;
  }
}

/**
 * Run `action` in `repo` through Git Activity, behind a running dialog unless it is to run in the
 * background. Nothing is sent when the repository is no longer the one shown, unless the action
 * may run in another.
 */
export function startAction(action: RepositoryAction, repo: string, options: ActionOptions = {}) {
  const viewRepo = selectedRepo.value;
  if (viewRepo === undefined || (!options.otherRepo && viewRepo !== repo)) {
    closeDialog();
    options.onComplete?.(window.l10n.unableToRunGitAction);
    return;
  }
  let call: RpcCall | undefined;
  // Git Activity offers the same stop, for work without a dialog or whose dialog was hidden.
  const stop = usesNetwork(action) ? { onCancel: () => call?.cancel() } : {};
  const entry = beginActivity(action, repo, stop);
  if (!options.background) {
    openRunningDialog(entry.title, {
      detail: [repo, entry.detail].filter(Boolean).join("\n"),
      started: entry.started,
      ...stop
    });
  }
  const running = { action, repo, entry, dialog: dialog.value, viewRepo, options };
  call = rpcClient.call("git.action", { repo, action }, ({ error }) =>
    settleAction(running, error?.message ?? null)
  );
}

/**
 * Read again what the action may have changed, whether it failed or not: the graph, when the
 * repository shown now is one it can have changed, wherever the user was when it was sent;
 * otherwise only what lists the other repositories. An action of the graph's own that was sent
 * elsewhere, such as to a submodule's parent, counts for the repository it was sent from.
 */
function readAgainAfter({ repo, viewRepo, options }: Running) {
  if (!(options.mutates ?? !options.background)) {
    return;
  }
  const shown = selectedRepo.value;
  if (reaches(repo, shown) || (!options.background && viewRepo === shown)) {
    refresh();
  } else {
    workspaceRevision.value++;
  }
}

/**
 * Take the answer to an action. Its running dialog closes or shows the failure. Once that dialog
 * was hidden or replaced, or the user has moved to another repository, a newer dialog stays and
 * a failure waits in Git Activity.
 */
function settleAction(running: Running, error: string | null) {
  const { action, entry, viewRepo, options } = running;
  readAgainAfter(running);
  finishActivity(entry, error);
  options.onComplete?.(error);
  // A caller with its own completion handler shows the result of background work itself.
  if (options.background && (error === null || options.onComplete !== undefined)) {
    return;
  }
  const sameDialog = dialog.value === running.dialog;
  const sameRepo = selectedRepo.value === viewRepo;
  if (sameDialog && sameRepo) {
    if (error === null) {
      closeDialog();
    } else {
      openErrorDialog(window.l10n[failureTitles[action.kind] ?? "unableToRunGitAction"], error);
    }
    return;
  }
  if (sameDialog && !options.background) {
    closeDialog();
  }
  if (error !== null) {
    reportUnseenFailure(entry);
  }
}

/**
 * Whether what happens in `repo` can show in the graph of `shown`: the same repository, one
 * inside it, such as a submodule, or one around it. A repository elsewhere changes nothing
 * there, and should it share its refs, as a linked worktree does, the watcher reports them.
 */
export function reaches(repo: string, shown: string | undefined): boolean {
  return (
    shown !== undefined &&
    (repo === shown || repo.startsWith(`${shown}/`) || shown.startsWith(`${repo}/`))
  );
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
