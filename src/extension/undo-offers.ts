import * as vscode from "vscode";

import { safetyTitle } from "@/backend/queries/safetyNet";
import type { ActionOutcome } from "@/backend/service";
import type { RepositoryAction } from "@/backend/types";
import { rpcNotify } from "@/extension/rpc/rpc-notify";
import { detach } from "@/extension/util/detach";

/** Run an action of the extension's own in `repo`. Rejects with the reason when it fails. */
type RunAction = (repo: string, action: RepositoryAction) => Promise<void>;

/** Say what was done and offer `label`, which runs `undo`. The page reloads whatever comes of it. */
function offer(message: string, label: string, undo: () => Promise<void>) {
  const offered = Promise.resolve(vscode.window.showInformationMessage(message, label)).then(
    async (choice) => {
      if (choice !== label) {
        return;
      }
      let failure: string | undefined;
      try {
        await undo();
      } catch (error) {
        failure = error instanceof Error ? error.message : String(error);
      }
      void rpcNotify.notify("view.refresh", null);
      if (failure !== undefined) {
        detach(vscode.window.showErrorMessage(failure), "Reporting the failed undo");
      }
    }
  );
  detach(offered, label);
}

/** Offer to put back what a finished action replaced, where something was kept of it. */
export function offerUndo(repo: string, { effect, record }: ActionOutcome, run: RunAction) {
  if (effect?.kind === "restored" && effect.backup !== null) {
    const { backup } = effect;
    offer(
      vscode.l10n.t(
        "Restored {0}. Its previous contents are kept in Git until its next garbage collection.",
        backup.path
      ),
      vscode.l10n.t("Undo Restore"),
      () => run(repo, { kind: "undoRestore", backup })
    );
  }
  if (record?.undoable) {
    offer(
      vscode.l10n.t(
        "{0} is done. The Safety Net kept what it replaced, so it can be undone.",
        safetyTitle(record)
      ),
      vscode.l10n.t("Undo"),
      () => run(repo, { kind: "undoSafetyNet", id: record.id })
    );
  }
}
