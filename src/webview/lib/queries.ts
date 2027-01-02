import { effect } from "@preact/signals";
import type { ComponentChildren } from "preact";

import type { RepositoryQuery, RepositoryQueryData, RepositoryState } from "@/backend/types";
import {
  closeDialog,
  openContentDialog,
  openErrorDialog,
  openRunningDialog
} from "@/webview/lib/dialogs";
import { type RpcCall, rpcClient } from "@/webview/lib/rpc-client";
import { dialog, selectedRepo } from "@/webview/lib/stores";
import type { DialogState } from "@/webview/types";

// Every `git.query` the page makes starts here, but for the one that reads the repository state shown
// around the graph (`state-reads.ts`): panel reads, owned by a component that disposes them, and
// the one read a loading dialog waits for.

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

/** The read that the loading dialog `owner` waits for. Anything else showing abandons it. */
let dialogRead: { call: RpcCall; repo: string; owner: DialogState | null } | undefined;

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
