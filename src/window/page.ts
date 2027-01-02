import { basename } from "node:path";

import * as l10n from "@vscode/l10n";

import { createGit } from "@/backend/gitClient";
import { findGitRepos } from "@/backend/queries/repoSearch";
import type { RepoManager } from "@/backend/repoManager";
import { type PageChannel, type RpcLog, serveRpc } from "@/backend/rpcServer";
import { createGitService } from "@/backend/service";
import { DEFAULT_DISPLAY, DEFAULT_SETTINGS } from "@/shared/defaultSettings";
import { pageHtml } from "@/shared/pageHtml";
import { getWebviewLocalizedStrings } from "@/strings/webview";
import type { RpcNotificationMap, RpcNotificationName } from "@/types";
import { copyText, openAddress } from "@/window/programs";
import { THEME } from "@/window/theme";
import { watchRepository } from "@/window/watch";
import type { Zed } from "@/window/zed";

/** What the window was asked to show. */
export type WindowRequest = {
  /** The folder whose repositories it offers. */
  folder: string;
  /** A commit to show with its details, and the repository it is in. */
  commit: { repo: string; hash: string } | null;
};

/** Answers for what belongs to VS Code, which the page does not offer here. */
const notHere = () => false;

/** The page's HTML in the language chosen last. `language` is for dates and screen readers. */
export function windowHtml(language: string): string {
  return pageHtml({
    title: "Branchwise",
    root: {
      lang: language,
      "data-loading": l10n.t("Loading…"),
      "data-init-failed": l10n.t("Unable to open the graph: {0}"),
      "data-rpc-timeout": l10n.t("The extension did not answer in time: {0}"),
      "data-host-gone": l10n.t("Branchwise has stopped. Open its window again from your editor.")
    },
    head: [
      '<meta name="viewport" content="width=device-width, initial-scale=1.0">',
      `<style>${THEME}</style>`,
      '<link rel="stylesheet" href="web.min.css">'
    ],
    scripts: ['<script src="web.min.js"></script>']
  });
}

/**
 * Serve the page in a window of its own on `channel`. It shows the repositories and changes
 * nothing in them: the service refuses every action that would.
 */
export function serveWindowPage(
  channel: PageChannel,
  {
    request,
    gitPath,
    language,
    repoManager,
    zed,
    log
  }: {
    request: WindowRequest;
    gitPath: string;
    language: string;
    repoManager: RepoManager;
    zed: Zed;
    log: RpcLog;
  }
): { dispose(): void } {
  const gitFor = (repo: string) => createGit(repo, gitPath);
  let notifications = 0;
  function notify<N extends RpcNotificationName>(name: N, message: RpcNotificationMap[N]) {
    void channel.postMessage({
      kind: "rpc.notify",
      id: `notify-${++notifications}`,
      name,
      message
    });
  }

  let watched: { repo: string; dispose(): void } | undefined;
  function watchRepo(repo: string) {
    if (watched?.repo !== repo) {
      watched?.dispose();
      const watcher = watchRepository(gitFor(repo), () => notify("repo.updated", { path: repo }));
      watched = { repo, dispose: () => watcher.dispose() };
    }
  }

  const listRepos = () =>
    findGitRepos(
      [request.folder],
      gitPath,
      DEFAULT_SETTINGS.maxDepthOfRepoSearch,
      DEFAULT_SETTINGS.nestedRepoSearchDepth
    );

  const service = createGitService({
    config: {
      gitPath: () => gitPath,
      dateType: () => DEFAULT_SETTINGS.dateType,
      showSignatures: () => DEFAULT_SETTINGS.showSignatures,
      showUncommittedChanges: () => DEFAULT_SETTINGS.showUncommittedChanges
    },
    readOnly: true,
    repoManager,
    listRepos,
    notify,
    onShow: watchRepo,
    showEffect: (repo, _action, effect) => zed.openEffect(gitFor(repo), effect)
  });

  const server = serveRpc(
    channel,
    {
      ...service.handlers,
      "webview.initialize": () => ({
        l10n: getWebviewLocalizedStrings(),
        config: { ...DEFAULT_DISPLAY, dragAndDrop: false, locale: language },
        features: { actions: false, editorViews: false }
      }),
      "repo.scan": async () => ({
        repos: (await listRepos()).map((path) => ({ name: basename(path), path }))
      }),
      "page.ready": () => {
        if (request.commit !== null) {
          const { repo, hash } = request.commit;
          // Shown once. A page loaded again stays where it was.
          request.commit = null;
          notify("repo.select", { name: basename(repo), path: repo });
          notify("view.reveal", { repo, hash, details: true });
        }
        return null;
      },
      "diff.open": async (diff) => {
        await zed.openCommitDiff(gitFor(diff.repo), diff);
        return null;
      },
      "clipboard.copy": async (text: unknown) => typeof text === "string" && copyText(text),
      "url.open": async (url: unknown) => {
        // Only web addresses, so that the page cannot start another program.
        if (typeof url !== "string" || !/^https?:\/\/[^/\s]/i.test(url) || !URL.canParse(url)) {
          throw new Error("Invalid address");
        }
        await openAddress(url);
        return true;
      },
      "git.init": notHere,
      "git.clone": notHere,
      "folder.open": notHere,
      "settings.open": notHere,
      "docs.open": notHere,
      "walkthrough.open": notHere,
      "scm.show": notHere,
      "goTo.show": notHere
    },
    log
  );

  return {
    dispose() {
      server.dispose();
      watched?.dispose();
    }
  };
}
