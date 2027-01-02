import type { PageMessage } from "@/types";
import { browserHost } from "@/webview/lib/browser-host";

/** Whatever shows the page and answers it: VS Code, or a program serving a browser window. */
export type PageHost = {
  postMessage(message: PageMessage): void;
  /** Hand every message from the host to `receive`, unchecked, for the rest of the page's life. */
  listen(receive: (message: unknown) => void): void;
  /** What the page last saved, or nothing; unchecked, so readers must check it. */
  getState(): unknown;
  /** Keep `state` for as long as the page's tab or window is there. */
  setState(state: unknown): void;
};

/** The webview API. VS Code's messages arrive as `message` events of the window. */
function vscodeHost(): PageHost {
  const vscode = acquireVsCodeApi();
  return {
    postMessage: (message) => vscode.postMessage(message),
    listen: (receive) =>
      window.addEventListener("message", (event: MessageEvent<unknown>) => receive(event.data)),
    getState: () => vscode.getState(),
    setState: (state) => vscode.setState(state)
  };
}

/**
 * The host of this page. VS Code lets a page acquire its API only once, so this module does it
 * while loading (other modules read the saved state as they load) and the others import it.
 */
export const host: PageHost = typeof acquireVsCodeApi === "function" ? vscodeHost() : browserHost();
