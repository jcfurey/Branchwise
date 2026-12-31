import { basename } from "node:path";

import * as vscode from "vscode";

import { workTreeRoot } from "@/backend/utils/git";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { extConfig } from "@/extension/config";
import { EXTENSION_NAME } from "@/extension/constants";
import { createWebviewHtml } from "@/extension/html";
import { createMessageProtocol } from "@/extension/legacy";
import { createRepoSelection, getSourceControlRepo } from "@/extension/repoSelection";
import { initRpcNotify, rpcNotify } from "@/extension/rpc/rpc-notify";
import { createRpcServer } from "@/extension/rpc/rpc-server";
import { initConfigWatcher } from "@/extension/watchers/config.watcher";
import { watchGitRepo } from "@/extension/watchers/git-repo.watcher";
import { watchGitDir } from "@/extension/watchers/git.watcher";
import { addSessionRepo, invalidateWorkspaceScan } from "@/extension/workspace-scan";
import type { ResponseMessage, SidebarPane } from "@/types";

/**
 * What the page should show in a repository once it has selected it: the history of a file, or
 * of some of its lines, as `fileHistory` describes them, or a commit with its details open.
 */
export type RepoRequest =
  | Omit<Extract<ResponseMessage, { command: "fileHistory" }>, "command" | "repo">
  | { commit: string };

export type ViewCommand = {
  (sourceControl?: Pick<vscode.SourceControl, "rootUri">, file?: string): void;
  showPane(pane: SidebarPane): void;
  goTo(): void;
  /** Open the graph on the repository that contains `folder` and show `request` there. */
  show(folder: string, request: RepoRequest): void;
};

type PendingRequest = RepoRequest & { repo: string };

/** The graph panel while it is open, with everything that lives and dies with it. */
type OpenGraph = {
  panel: vscode.WebviewPanel;
  selection: ReturnType<typeof createRepoSelection>;
  /** Whether the page has reported that it listens. */
  ready: boolean;
  attachments: vscode.Disposable[];
};

/**
 * The `branchwise.view` command. It opens the one graph panel or brings it forward, selects the
 * repository of a Source Control or File History click, and opens side panes and the Go to
 * picker on request. The editor's line commands open it on a line history or a commit.
 */
export function createViewCommand(ctx: vscode.ExtensionContext): ViewCommand {
  // Both serve every panel of the session.
  const protocol = createMessageProtocol(ctx);
  const rpcServer = createRpcServer();

  let graph: OpenGraph | undefined;
  let pendingRequest: PendingRequest | undefined;
  let pendingPane: SidebarPane | undefined;
  /** The Go to picker was asked for before the page could hear of it. */
  let pendingGoTo = false;
  /** Only the latest click with a folder in the current panel may select its repository. */
  let clicks = 0;

  function showPendingPane() {
    if (graph?.ready && pendingPane !== undefined) {
      const pane = pendingPane;
      pendingPane = undefined;
      void rpcNotify.notify("view.showPane", { pane });
    }
  }

  function showPendingGoTo() {
    if (graph?.ready && pendingGoTo) {
      pendingGoTo = false;
      void rpcNotify.notify("view.goTo", null);
    }
  }

  function onPageReady(opened: OpenGraph) {
    opened.ready = true;
    // The pane goes first; the selection sends its pending repository after this returns. The
    // page waits for that repository before it asks for the picker.
    showPendingPane();
    showPendingGoTo();
  }

  function onRepoSent(webview: vscode.Webview, repo: string) {
    // The notification is posted within this call, so the page selects the repository before
    // it receives the file history or the commit below.
    void rpcNotify.notify("repo.select", { name: basename(repo), path: repo });
    const request = pendingRequest;
    if (request?.repo !== repo) {
      return;
    }
    pendingRequest = undefined;
    if ("commit" in request) {
      void rpcNotify.notify("view.reveal", { repo, hash: request.commit, details: true });
      return;
    }
    const message: ResponseMessage = { command: "fileHistory", ...request };
    void Promise.resolve(webview.postMessage(message)).catch(() => {});
  }

  /** Select the repository that contains a clicked folder, once Git has named its top level. */
  async function followClick(folder: string, request: RepoRequest | undefined) {
    const click = ++clicks;
    const top = await workTreeRoot(folder, extConfig.gitPath()).catch(() => null);
    const repo = top ?? folder;
    // Offer it in the picker even when a newer click or a closed panel means it is not selected.
    addSessionRepo(repo);
    if (click !== clicks || graph === undefined) {
      return;
    }
    pendingRequest = request === undefined ? undefined : { ...request, repo };
    graph.selection.select(repo);
  }

  function openGraph(): OpenGraph {
    const extensionUri = ctx.extensionUri;
    const panel = vscode.window.createWebviewPanel(
      "branchwise",
      EXTENSION_NAME,
      vscode.window.activeTextEditor?.viewColumn ?? vscode.ViewColumn.One,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: [vscode.Uri.joinPath(extensionUri, "out")]
      }
    );
    /** Give the tab the icon its setting asks for: at first, and again when that changes. */
    const showTabIcon = () => {
      panel.iconPath =
        extConfig.tabIconColourTheme() === "colour"
          ? vscode.Uri.joinPath(extensionUri, "resources", "webview-icon.svg")
          : {
              light: vscode.Uri.joinPath(extensionUri, "resources", "webview-icon-light.svg"),
              dark: vscode.Uri.joinPath(extensionUri, "resources", "webview-icon-dark.svg")
            };
    };
    showTabIcon();

    const attachments = [
      protocol.attach(panel),
      rpcServer.attach(panel.webview),
      initRpcNotify(panel.webview),
      initConfigWatcher(showTabIcon),
      watchGitDir(),
      watchGitRepo()
    ];
    // Repositories can come and go while the panel is closed and its watchers are gone.
    invalidateWorkspaceScan();
    const opened: OpenGraph = {
      panel,
      attachments,
      ready: false,
      selection: createRepoSelection(
        panel.webview,
        (repo) => onRepoSent(panel.webview, repo),
        () => onPageReady(opened)
      )
    };
    // Every listener exists before the page loads, so none of its messages is missed.
    panel.webview.html = createWebviewHtml(ctx, panel.webview);

    panel.onDidDispose(() => {
      if (graph !== opened) {
        return;
      }
      // Requests for this page end with it; the next panel starts afresh.
      clicks++;
      graph = undefined;
      pendingRequest = undefined;
      pendingPane = undefined;
      pendingGoTo = false;
      for (const attachment of opened.attachments) {
        attachment.dispose();
      }
      opened.selection.dispose();
    });
    return opened;
  }

  function view(sourceControl?: Pick<vscode.SourceControl, "rootUri">, file?: string): void {
    // Only a click with a folder selects a repository. A call without one leaves a pending file
    // history alone: the page shows it once ready, unless a newer click or the panel's closing
    // comes first.
    const folder = getSourceControlRepo(sourceControl);
    if (folder !== undefined) {
      void followClick(folder, file === undefined ? undefined : { path: file });
    }
    openOrReveal();
  }

  function openOrReveal() {
    if (graph === undefined) {
      graph = openGraph();
    } else {
      graph.panel.reveal(vscode.window.activeTextEditor?.viewColumn);
    }
  }

  function showPane(pane: SidebarPane): void {
    // Only the last pane asked for before the page is ready is shown.
    pendingPane = pane;
    view();
    showPendingPane();
  }

  function goTo(): void {
    pendingGoTo = true;
    if (graph === undefined) {
      graph = openGraph();
    } else {
      // Forward, but without the keyboard: the picker takes it as it opens. The workbench hands
      // a revealed page the keyboard a moment later, which could be after the picker opened, and
      // a picker that loses the keyboard closes.
      graph.panel.reveal(vscode.window.activeTextEditor?.viewColumn, true);
    }
    showPendingGoTo();
  }

  function show(folder: string, request: RepoRequest): void {
    void followClick(normalizeRepoPath(folder), request);
    openOrReveal();
  }

  return Object.assign(view, { showPane, goTo, show });
}
