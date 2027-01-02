import * as vscode from "vscode";

import { gitClientFactory } from "@/backend/gitClient";
import { createRepoManager, type RepoManager } from "@/backend/repoManager";
import { serveRpc } from "@/backend/rpcServer";
import { createGitService } from "@/backend/service";
import { type Config, extConfig, gitPathSettled } from "@/extension/config";
import { DiffDocProvider } from "@/extension/diff-doc-provider";
import { DiffFileProvider } from "@/extension/diff-file-provider";
import { openCommitDiff } from "@/extension/diffs";
import { openEffect } from "@/extension/effects";
import { ExtensionState } from "@/extension/extension-state";
import { editorHandlers } from "@/extension/rpc/handlers";
import { rpcNotify } from "@/extension/rpc/rpc-notify";
import { offerUndo } from "@/extension/undo-offers";
import { checkUnsavedEditors } from "@/extension/unsaved-editors";
import { logger } from "@/extension/util/logger";
import {
  muteGitRepoWatcher,
  selectWatchedRepo,
  setGraphVisible,
  unmuteGitRepoWatcher
} from "@/extension/watchers/git-repo.watcher";
import { repositoryReadStarted } from "@/extension/watchers/repository-reads";
import { invalidateWorkspaceScan, listRepos } from "@/extension/workspace-scan";

/**
 * Reads the Git path anew for each client, so a changed setting applies to the next diff. VS Code
 * asks for the diffs it restores with a window while it may still be looking for Git itself.
 */
function clientFor(repo: string) {
  const make = () => gitClientFactory(repo, extConfig.gitPath()).getInstance();
  return gitPathSettled()?.then(make) ?? make();
}

/**
 * Serve the page on `panel` until the result is disposed. Everything is in place when this
 * returns, so a page loaded afterwards cannot send a message nobody hears. `onReady` runs each
 * time the page says that it listens.
 */
export function serveGraphPage(
  panel: Pick<vscode.WebviewPanel, "webview" | "visible" | "onDidChangeViewState">,
  // Settings are read when a request needs them, so a changed setting applies to the next one.
  { config, repoManager }: { config: Config; repoManager: RepoManager },
  onReady: () => void
): { dispose(): void } {
  let visible = panel.visible;
  // A panel behind another tab is not told of changes; showing it refreshes it below.
  setGraphVisible(visible);

  /** The repository the page shows, as far as its reads say. */
  let shownRepo: string | undefined;
  /** The panel was hidden and shown again, and the page has yet to read its repository anew. */
  let shownAgain = false;
  /** The panel has closed; actions its page started may still be running. */
  let closed = false;

  const service = createGitService({
    config,
    repoManager,
    listRepos: () =>
      listRepos(config.gitPath(), config.maxDepthOfRepoSearch(), config.nestedRepoSearchDepth()),
    notify: (name, message) => void rpcNotify.notify(name, message),
    onShow(repo) {
      if (repo === shownRepo && !shownAgain) {
        return;
      }
      shownRepo = repo;
      shownAgain = false;
      try {
        selectWatchedRepo(repo, config.gitPath());
      } catch (error) {
        // A watcher that cannot start costs refreshes, not the read.
        logger.debug(`Unable to select repository: ${repo}`, error);
      }
    },
    onRead: repositoryReadStarted,
    // The action's own writes must not make the graph reload halfway through.
    onHold: muteGitRepoWatcher,
    onRelease(repo) {
      unmuteGitRepoWatcher(repo);
      if (closed) {
        // The answer goes to a panel that is gone, and the watcher was kept quiet for the
        // action's own writes. Whichever graph shows now is told, or it never learns.
        void rpcNotify.notify("repo.updated", { path: repo });
      }
    },
    beforeAction: checkUnsavedEditors,
    async showEffect(repo, action, effect) {
      await openEffect(repo, effect);
      if (action.kind === "submodule") {
        // A submodule may have appeared or gone, so the picker scans again.
        invalidateWorkspaceScan([repo]);
      }
    },
    onDone: (repo, outcome) => offerUndo(repo, outcome, service.runAction)
  });

  const server = serveRpc(
    panel.webview,
    {
      ...editorHandlers,
      ...service.handlers,
      "page.ready": () => {
        onReady();
        return null;
      },
      "diff.open": async (request) => {
        await openCommitDiff(request, config.gitPath());
        return null;
      }
    },
    logger
  );

  const viewState = panel.onDidChangeViewState(() => {
    // Focus and column changes fire this too; only a change of visibility matters.
    if (panel.visible === visible) {
      return;
    }
    visible = panel.visible;
    setGraphVisible(visible);
    if (visible) {
      // The reads that the refresh starts count as a new selection of the repository.
      shownAgain = true;
      void rpcNotify.notify("view.refresh", null);
    }
  });

  return {
    dispose() {
      closed = true;
      server.dispose();
      viewState.dispose();
    }
  };
}

/**
 * What the graph page is served with. Created once per activation: every graph panel attached to
 * it shares the saved per-repository state, and the providers behind the documents and files of
 * diffs live until deactivation.
 */
export function createGraphPages(ctx: vscode.ExtensionContext) {
  // Creating the state also clears the avatar cache that earlier versions kept.
  const repoManager = createRepoManager(new ExtensionState(ctx));

  // Diff editors restored from an earlier session may load repositories this workspace saved.
  const isSavedRepo = (repo: string) => repoManager.get(repo) !== undefined;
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
    /** Serve the page on `panel` until the result is disposed, as `serveGraphPage` does. */
    attach(panel: vscode.WebviewPanel, onReady: () => void): { dispose(): void } {
      const page = serveGraphPage(panel, { config: extConfig, repoManager }, onReady);
      const attachment = {
        dispose() {
          if (attachments.delete(attachment)) {
            page.dispose();
          }
        }
      };
      attachments.add(attachment);
      return attachment;
    }
  };
}
