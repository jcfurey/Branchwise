import type { RepositoryAction } from "@/backend/types";
import { remoteForRef } from "@/shared/remotes";
import type { LocalizedStrings } from "@/strings/webview";
import { openSync } from "@/webview/components/history/WorkflowTools";
import {
  closeDialog,
  openErrorDialog,
  openFormDialog,
  openRunningDialog,
  refresh
} from "@/webview/lib/actions";
import {
  beginActivity,
  finishActivity,
  reportUnseenFailure,
  type ActivityEntry
} from "@/webview/lib/activity";
import {
  confirmRepositoryAction,
  requestRepositoryQuery,
  workspaceRevision
} from "@/webview/lib/repository-actions";
import { rpcClient, type RpcAnswer, type RpcCall } from "@/webview/lib/rpc-client";
import { dialog, selectedRepo } from "@/webview/lib/stores";
import { reaches } from "@/webview/lib/workspace-actions";
import type { DialogState } from "@/webview/types";
import { format } from "@/webview/utils/format";

type RemoteAction =
  | "push"
  | "pull"
  | "fetch"
  | "checkout"
  | "tagPush"
  | "tagDelete"
  | "branchDelete";
/** Called once a push has succeeded, with the remote and the branch name it was pushed to. */
type OnPushed = (remote: string, remoteBranch: string) => void;

/** What a dialog about remotes was opened for, kept until the remotes have been read. */
type RemoteRequest = {
  repo: string;
  action: RemoteAction;
  branchName: string;
  remoteRef: string | undefined;
  onPushed: OnPushed | undefined;
};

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

/** The read of the remotes that the dialog opened last waits for. */
let remotesRead: RpcCall | undefined;

/**
 * Load the remotes, then open the dialog of `action`. A push given `onPushed` starts with
 * "set upstream" ticked, and calls it once the push has succeeded.
 */
export function openRemoteAction(
  action: RemoteAction,
  branchName = "",
  remoteRef?: string,
  onPushed?: OnPushed
) {
  const repo = selectedRepo.value;
  if (repo === undefined) {
    return;
  }
  openRunningDialog(window.l10n.loadingRemotes);
  const waiting = dialog.value;
  const request = { repo, action, branchName, remoteRef, onPushed };
  remotesRead?.drop();
  remotesRead = rpcClient.call(
    "git.remotes",
    { repo, branchName: action === "push" || action === "pull" ? branchName : null },
    (answer) => {
      if (dialog.value !== waiting) {
        return;
      }
      if (selectedRepo.value !== repo) {
        closeDialog();
        return;
      }
      openRemoteDialog(request, answer);
    }
  );
}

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

/** Ask what the dialog of `request` is about, now that the remotes to choose from are known. */
function openRemoteDialog(request: RemoteRequest, { result, error }: RpcAnswer<"git.remotes">) {
  if (error !== null) {
    openErrorDialog(window.l10n.unableToLoadRemotes, error.message);
    return;
  }
  const { repo, branchName, action } = request;
  // Checking out a remote-tracking ref needs no remote, even one that was removed.
  if (result.remotes.length === 0 && action !== "checkout") {
    openErrorDialog(window.l10n.noRemotesConfigured);
    return;
  }

  const { upstream } = result;
  const preferred =
    action === "push" || action === "tagPush" ? result.pushRemote : upstream?.remote;
  const refRemote = result.remotes
    .filter((remote) => request.remoteRef?.startsWith(remote + "/"))
    .toSorted((a, b) => b.length - a.length)[0];
  // Another remote's name would cut the wrong prefix from the ref.
  if (action === "branchDelete" && refRemote === undefined) {
    openErrorDialog(window.l10n.remoteNotConfigured.replace("{0}", request.remoteRef ?? ""));
    return;
  }
  const remote =
    refRemote ??
    result.remotes.find((name) => name === preferred) ??
    result.remotes.find((name) => name === "origin") ??
    result.remotes[0] ??
    "";
  const remoteBranch = upstream?.remote === remote ? upstream.branchName : branchName;
  const options = result.remotes.map((name) => ({ label: name, value: name }));
  const source = branchName === "" ? null : `ref:head:${branchName}`;

  if (action === "checkout") {
    const remoteRef = request.remoteRef!;
    // The part after the ref's own remote; for a removed remote, after its first segment.
    const suggestion = remoteRef.slice(remoteForRef(remoteRef, result.remotes).length + 1);
    openFormDialog({
      message: format(window.l10n.dialogCheckoutRemoteTitle, <b>{remoteRef}</b>),
      inputs: [
        { kind: "ref", value: suggestion },
        {
          kind: "checkbox",
          label: window.l10n.fetchBeforeCheckout,
          value: refRemote !== undefined
        }
      ],
      action: window.l10n.checkoutBranch,
      source: `ref:remote:${remoteRef}`,
      onSubmit: ([localBranch, fetch]) =>
        startAction(
          { kind: "checkoutBranch", branchName: localBranch, remoteBranch: remoteRef, fetch },
          repo
        )
    });
  } else if (action === "tagPush" || action === "tagDelete" || action === "branchDelete") {
    const name =
      action === "branchDelete" ? request.remoteRef!.slice(remote.length + 1) : branchName;
    const label =
      action === "tagPush"
        ? window.l10n.pushTag
        : action === "tagDelete"
          ? window.l10n.deleteRemoteTag
          : window.l10n.deleteRemoteBranch;
    openFormDialog({
      message: (
        <>
          {label}: <b>{name}</b>
        </>
      ),
      inputs: [{ kind: "select", label: window.l10n.remote, value: remote, options }],
      action: label,
      source: null,
      onSubmit: ([destination]) => {
        if (action === "tagPush") {
          startAction({ kind: "pushTag", remote: destination, tagName: name }, repo);
          return;
        }
        const confirm = (deletion: Extract<RepositoryAction, { kind: "deleteRemoteRef" }>) =>
          confirmRepositoryAction(
            format(
              window.l10n.deleteRemoteRefConfirm,
              <b>
                {name}
                {deletion.refType === "branch" && <code> ({deletion.expectedRemoteHash})</code>}
              </b>,
              <b>{destination}</b>
            ),
            label,
            deletion,
            repo
          );
        if (action === "tagDelete") {
          confirm({ kind: "deleteRemoteRef", name, remote: destination, refType: "tag" });
        } else {
          requestRepositoryQuery(
            { kind: "lease", remote: destination, branch: name },
            (data) => {
              if (data.kind === "lease") {
                confirm({
                  kind: "deleteRemoteRef",
                  name,
                  remote: destination,
                  refType: "branch",
                  expectedRemoteHash: data.hash
                });
              }
            },
            repo,
            label
          );
        }
      }
    });
  } else if (action === "fetch") {
    openFormDialog({
      message: window.l10n.dialogFetchTitle,
      inputs: [
        {
          kind: "select",
          label: window.l10n.remote,
          value: refRemote ?? "",
          options: [{ label: window.l10n.allRemotes, value: "" }, ...options]
        },
        { kind: "checkbox", label: window.l10n.pruneRemoteBranches, value: false }
      ],
      action: window.l10n.fetch,
      source,
      onSubmit: ([selectedRemote, prune]) =>
        startAction({ kind: "fetchRemote", remote: selectedRemote || null, prune }, repo)
    });
  } else if (action === "push") {
    openFormDialog({
      message: format(window.l10n.dialogPushBranchTitle, <b>{branchName}</b>),
      inputs: [
        { kind: "select", label: window.l10n.remote, value: remote, options },
        { kind: "ref", label: window.l10n.remoteBranch, value: remoteBranch },
        {
          kind: "checkbox",
          label: window.l10n.setUpstream,
          value: upstream === null || request.onPushed !== undefined
        },
        { kind: "checkbox", label: window.l10n.forceWithLease, value: false }
      ],
      action: window.l10n.previewPush,
      source,
      onSubmit: ([selectedRemote, destination, setUpstream, force]) => {
        const { onPushed } = request;
        openSync(
          repo,
          branchName,
          selectedRemote,
          destination,
          { operation: "push", setUpstream, force },
          onPushed && (() => onPushed(selectedRemote, destination))
        );
      }
    });
  } else {
    openFormDialog({
      message: format(window.l10n.dialogPullBranchTitle, <b>{branchName}</b>),
      inputs: [
        { kind: "select", label: window.l10n.remote, value: remote, options },
        { kind: "ref", label: window.l10n.remoteBranch, value: remoteBranch }
      ],
      action: window.l10n.previewPull,
      source,
      onSubmit: ([selectedRemote, destination]) => {
        let running: DialogState | null = null;
        startAction({ kind: "fetch", remote: selectedRemote }, repo, {
          onComplete: (failure) => {
            // Once its dialog was hidden, the fetch is all there is: no review takes the place
            // of what the user is doing now. A failure is shown as any other action's.
            if (failure !== null || selectedRepo.value !== repo || dialog.value !== running) {
              return;
            }
            openSync(repo, branchName, selectedRemote, destination, {
              operation: "pull",
              setUpstream: false,
              force: false
            });
          }
        });
        running = dialog.value;
      }
    });
  }
}
