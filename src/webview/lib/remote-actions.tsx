import type { RepositoryAction } from "@/backend/types";
import { remoteForRef } from "@/shared/remotes";
import { openSync } from "@/webview/components/history/WorkflowTools";
import {
  closeDialog,
  openErrorDialog,
  openFormDialog,
  openRunningDialog
} from "@/webview/lib/dialogs";
import { requestRepositoryQuery } from "@/webview/lib/queries";
import { confirmRepositoryAction, startAction } from "@/webview/lib/repository-actions";
import { type RpcAnswer, type RpcCall, rpcClient } from "@/webview/lib/rpc-client";
import { dialog, selectedRepo } from "@/webview/lib/stores";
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
