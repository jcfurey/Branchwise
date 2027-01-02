import { vi } from "vitest";

import type { LocalizedStrings } from "@/strings/webview";
import type { GitRepo, RpcMethod, WebviewConfig } from "@/types";

import { deliver } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";

export type Reply = { result: unknown } | { error: string };
/** What the fake extension does with a request: answer it, later, or never (`undefined`). */
export type Answer = Reply | Promise<Reply> | undefined;

/** Strings the page shows in English; the rest read as their key names. */
export const PAGE_STRINGS = new Proxy({} as LocalizedStrings, {
  get: (_target, key) =>
    ({
      unableToLoadRepositories: "Unable to load repositories: {0}",
      retry: "Retry"
    })[key as string] ?? String(key)
});

export const PAGE_CONFIG: WebviewConfig = {
  locale: "en",
  dateFormat: "Relative",
  dateSeparators: true,
  dragAndDrop: true,
  graphStyle: "angular",
  graphColours: ["#0085d9"],
  initialLoadCommits: 123,
  issueLinks: [],
  loadMoreCommits: 50,
  markAppliedCommits: true,
  autoCenterCommitDetailsView: false,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  rowDensity: "default",
  overviewMarkers: true,
  showChangesColumn: false,
  showCurrentBranchByDefault: false,
  showNearestBranch: true,
  showWorktrees: true,
  singleKeyShortcuts: true
};

export const initialized = (): Reply => ({
  result: {
    l10n: PAGE_STRINGS,
    config: PAGE_CONFIG,
    features: { actions: true, editorViews: true }
  }
});

export const scanned = (...repos: GitRepo[]): Reply => ({ result: { repos } });

export function repo(path: string): GitRepo {
  return { name: path.slice(path.lastIndexOf("/") + 1), path };
}

/** The document the extension's HTML gives the page, and the browser APIs jsdom lacks. */
export function prepareShell() {
  document.body.innerHTML = '<div id="app"></div>';
  Object.assign(document.documentElement.dataset, {
    loading: "Loading…",
    initFailed: "Unable to open the graph: {0}",
    rpcTimeout: "The extension did not answer in time: {0}"
  });
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    }
  );
  Element.prototype.scrollIntoView = () => {};
}

/** Answer the page's RPC requests the way `respond` says, a moment after each is posted. */
export function fakeExtension(respond: (method: RpcMethod) => Answer) {
  vscodeApi.postMessage.mockImplementation(
    (message: { kind?: string; id?: string; method?: RpcMethod }) => {
      if (message.kind !== "rpc.request") {
        return;
      }
      const answer = respond(message.method!);
      if (answer === undefined) {
        return;
      }
      void Promise.resolve(answer).then((reply) => {
        setTimeout(() => {
          deliver(
            "error" in reply
              ? {
                  kind: "rpc.response",
                  id: message.id,
                  success: false,
                  error: { message: reply.error }
                }
              : { kind: "rpc.response", id: message.id, success: true, result: reply.result }
          );
        }, 5);
      });
    }
  );
}

/** An extension that starts the page and answers its scans as `scan` says, and nothing else. */
export function fakeScans(scan: () => Answer) {
  fakeExtension((method) => {
    if (method === "webview.initialize") {
      return initialized();
    }
    return method === "repo.scan" ? scan() : undefined;
  });
}

export function app() {
  return document.getElementById("app")!;
}

/** A request that stays unanswered until the test lets it go. */
export function deferred() {
  let release!: (reply: Reply) => void;
  const answer = new Promise<Reply>((resolve) => {
    release = resolve;
  });
  return { answer, release };
}
