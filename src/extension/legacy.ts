import * as vscode from "vscode";

import { gitClientFactory } from "@/backend/gitClient";
import { extConfig, gitPathSettled } from "@/extension/config";
import { setGraphVisible } from "@/extension/watchers/git-repo.watcher";
import { DiffDocProvider } from "@/old-extension/diffDocProvider";
import { DiffFileProvider } from "@/old-extension/diffFileProvider";
import { ExtensionState } from "@/old-extension/extensionState";
import { registerMessageHandlers } from "@/old-extension/messageHandler";
import { createRepoManager } from "@/old-extension/repoManager";
import { webviewBridgeFactory } from "@/old-extension/webviewBridge";

/**
 * Reads the Git path anew for each client, so a changed setting applies to the next diff. VS Code
 * asks for the diffs it restores with a window while it may still be looking for Git itself.
 */
function clientFor(repo: string) {
  const make = () => gitClientFactory(repo, extConfig.gitPath()).getInstance();
  return gitPathSettled()?.then(make) ?? make();
}

/**
 * The `{ command }` message protocol that drives graph queries and Git actions. Created once per
 * activation: every graph panel attached to it shares the saved per-repository state, and the
 * providers behind the documents and files of diffs live until deactivation.
 */
export function createMessageProtocol(ctx: vscode.ExtensionContext) {
  // Creating the state also clears the avatar cache that earlier versions kept.
  const repoManager = createRepoManager(new ExtensionState(ctx));

  // Diff editors restored from an earlier session may load repositories this workspace saved.
  const isSavedRepo = (repo: string) => Object.hasOwn(repoManager.getRepos(), repo);
  const documents = new DiffDocProvider(clientFor, isSavedRepo);
  const files = new DiffFileProvider(clientFor, isSavedRepo);
  // `package.json` names both schemes among the activation events, so that VS Code starts the
  // extension for the diffs it restores with a window, which it asks for before anything else.
  const registrations = [
    vscode.workspace.registerTextDocumentContentProvider(DiffDocProvider.scheme, documents),
    vscode.workspace.registerFileSystemProvider(DiffFileProvider.scheme, files, {
      isCaseSensitive: true,
      isReadonly: true
    })
  ];
  /** What `attach` gave out and nobody has disposed yet: in practice, the open panel. */
  const attachments = new Set<{ dispose(): void }>();
  ctx.subscriptions.push({
    dispose() {
      // A window that closes or reloads does not dispose its panels first, and a long search
      // would go on without anyone left to read it.
      for (const attachment of attachments) {
        attachment.dispose();
      }
      for (const disposable of [...registrations, documents]) {
        disposable.dispose();
      }
    }
  });

  return {
    /**
     * Serve the protocol on `panel` until the result is disposed. Everything is in place when
     * this returns, so a page loaded afterwards cannot send a message nobody hears.
     */
    attach(panel: vscode.WebviewPanel): { dispose(): void } {
      let visible = panel.visible;
      // A panel behind another tab is not told of changes; showing it refreshes it below.
      setGraphVisible(visible);
      const bridge = webviewBridgeFactory(panel.webview);
      const handlers = registerMessageHandlers(bridge, { config: extConfig, repoManager });

      const viewState = panel.onDidChangeViewState(() => {
        // Focus and column changes fire this too; only a change of visibility matters.
        if (panel.visible === visible) {
          return;
        }
        visible = panel.visible;
        setGraphVisible(visible);
        if (visible) {
          // Say so first, so the reload the refresh starts counts as a new selection. A post
          // that fails means the panel is going away; there is nothing to do.
          handlers.onPanelShown();
          void Promise.resolve(bridge.post({ command: "refresh" })).catch(() => {});
        }
      });

      const attachment = {
        dispose() {
          if (!attachments.delete(attachment)) {
            return;
          }
          handlers.dispose();
          bridge.dispose();
          viewState.dispose();
        }
      };
      attachments.add(attachment);
      return attachment;
    }
  };
}
