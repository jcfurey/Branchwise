import * as vscode from "vscode";

import type { RepositoryEffect } from "@/backend/actions/repository";
import { openConflict } from "@/extension/conflicts";
import { asFileUri } from "@/extension/diff-file-provider";
import { showChanges, showDiff, sideAt, sideLabel, sideOf, sideOnDisk } from "@/extension/diffs";
import { previewKind } from "@/extension/file-preview";
import { detach } from "@/extension/util/detach";
import { abbrevCommit } from "@/shared/string";

/** Explain that a folder is a repository of its own, and offer to open its graph. */
function explainNestedRepository(folder: string) {
  const open = vscode.l10n.t("Open Its Graph");
  const choice = Promise.resolve(
    vscode.window.showInformationMessage(
      vscode.l10n.t(
        "{0} is a separate Git repository inside this one, so its files are not changes of this repository.",
        folder
      ),
      open
    )
  ).then((picked) =>
    picked === open
      ? vscode.commands.executeCommand("branchwise.view", { rootUri: vscode.Uri.file(folder) })
      : undefined
  );
  detach(choice, "Opening the nested repository");
}

/** Open whatever a repository action produced for the user to look at. */
export async function openEffect(repo: string, effect: RepositoryEffect) {
  if (!effect) {
    return;
  }
  switch (effect.kind) {
    case "worktree":
      await vscode.commands.executeCommand("vscode.openFolder", vscode.Uri.file(effect.path), true);
      return;
    case "reveal":
      await vscode.commands.executeCommand("revealFileInOS", vscode.Uri.file(effect.path));
      return;
    case "conflict":
      await openConflict(effect.path, effect.status);
      return;
    case "nestedRepository":
      explainNestedRepository(effect.path);
      return;
    case "document": {
      const document = await vscode.workspace.openTextDocument({
        language: "diff",
        content: effect.text
      });
      await vscode.window.showTextDocument(document, { preview: true });
      return;
    }
    case "diff":
      await showDiff(
        sideAt(repo, effect.before, effect.left),
        sideAt(repo, effect.after, effect.right),
        `${effect.after} (${sideLabel(effect.left)} ↔ ${sideLabel(effect.right)})`
      );
      return;
    case "changes":
      await showChanges(repo, effect);
      return;
    case "workingTreeDiff": {
      const group = effect.staged
        ? vscode.l10n.t("Staged Changes")
        : vscode.l10n.t("Working Tree Changes");
      await showDiff(
        sideOf(repo, effect.before, effect.left),
        effect.workingPath === null
          ? sideOf(repo, effect.after, effect.right)
          : sideOnDisk(effect.workingPath),
        `${effect.after} (${group})`
      );
      return;
    }
    case "historicalFile": {
      const { uri } = sideAt(repo, effect.path, effect.hash);
      // Titled with the commit, so versions of one file from several commits tell apart.
      await vscode.commands.executeCommand(
        "vscode.open",
        previewKind(effect.path) === null ? uri : asFileUri(uri),
        { preview: true },
        `${effect.path.slice(effect.path.lastIndexOf("/") + 1)} (${abbrevCommit(effect.hash)})`
      );
      return;
    }
    case "workingFile":
      await vscode.commands.executeCommand("vscode.open", vscode.Uri.file(effect.path), {
        preview: true
      });
      return;
    case "restoreDiff":
      // `destination` is absolute here; a file that does not exist yet compares as empty.
      await showDiff(
        effect.exists ? sideOnDisk(effect.destination) : sideAt(repo, effect.sourcePath, null),
        sideAt(repo, effect.sourcePath, effect.hash),
        `${effect.destination} ↔ ${effect.hash.slice(0, 12)}`
      );
      return;
    default:
      // A restore offers its undo once it has been answered; anything else opens nothing.
      return;
  }
}
