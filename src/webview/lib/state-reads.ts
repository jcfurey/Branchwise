import { batch } from "@preact/signals";

import type { RepositoryQueryData, RepositoryState } from "@/backend/types";
import { repositoryState, repositoryStateError } from "@/webview/lib/repository-state";
import { type RpcCall, rpcClient } from "@/webview/lib/rpc-client";
import { selectedRepo } from "@/webview/lib/stores";
import { requestWorktreeChanges } from "@/webview/lib/worktrees";
import { sameData } from "@/webview/utils/sameData";

/** The read of `repositoryState` under way. */
let stateRead:
  | {
      call: RpcCall;
      /** Reads everything, for a read after a change to files in the work tree only. */
      readAll: (() => void) | undefined;
    }
  | undefined;

function dropStateRead() {
  stateRead?.call.drop();
  stateRead = undefined;
}

/** Forget the loaded state, as when another repository is selected. */
export function resetRepositoryState(): void {
  dropStateRead();
  batch(() => {
    repositoryStateError.value = null;
    repositoryState.value = null;
  });
}

function readState(readAll?: () => void) {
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
        receiveState(result, error?.message ?? null, readAll);
      }
    }
  );
  stateRead = { call, readAll };
}

/** Load the selected repository's state again. What is shown stays until the answer. */
export function requestRepositoryState(): void {
  readState();
}

/**
 * Load the state again after a change to files in the work tree only. Should the answer show that
 * more has changed, as when the editor was told not to watch the Git directory, `readAll` is
 * called. When this read takes the place of one still under way that expected any change,
 * whoever asked for that one has asked for the rest too.
 */
export function requestStateAfterFileChange(readAll: () => void): void {
  readState(stateRead === undefined ? readAll : stateRead.readAll);
}

/** Whether two states of a repository differ in more than files in the work tree can change. */
function moreThanFilesDiffer(a: RepositoryState, b: RepositoryState) {
  const files = { conflicts: [], staged: 0 };
  return !sameData({ ...a, ...files }, { ...b, ...files });
}

/** Show the state that was read, or why it could not be. */
function receiveState(
  data: RepositoryQueryData | null,
  error: string | null,
  readAll?: () => void
) {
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
  if (readAll && state !== null && shown !== null && moreThanFilesDiffer(shown, state)) {
    // The state this asks for again brings the check of the other worktrees with it.
    readAll();
    return;
  }
  // Changes in other worktrees are checked apart, so a slow folder never holds up the state.
  requestWorktreeChanges(repositoryState.peek());
}
