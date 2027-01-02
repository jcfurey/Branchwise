import { vi } from "vitest";

import type { RepoManager } from "@/backend/repoManager";
import type { Config } from "@/extension/config";
import { serveGraphPage } from "@/extension/graph-page";
import { initRpcNotify } from "@/extension/rpc/rpc-notify";
import type {
  RpcError,
  RpcMethod,
  RpcMethodMap,
  RpcNotification,
  RpcNotificationMap,
  RpcNotificationName,
  RpcResponse
} from "@/types";

/** What the host posts to the page. */
export type HostMessage = RpcResponse | RpcNotification;

/** How a request ended: one of the two is null, unless the result is null as well. */
export type Ending<M extends RpcMethod> =
  | { result: RpcMethodMap[M]["result"]; error: null }
  | { result: null; error: RpcError };

/**
 * The graph page seen from the extension. `request` delivers a message the way VS Code does,
 * starting its handler within the call; `received` collects every post in order.
 */
export function hostPage(
  setup: {
    config?: Partial<Config>;
    repoManager?: Partial<RepoManager>;
    /** Observe a recorded message, including one sent after the request was answered. */
    onPost?: (message: HostMessage) => void;
    /** Replaces the recording post, for pages that fail to receive. */
    post?: (message: HostMessage) => PromiseLike<boolean>;
    onReady?: () => void;
  } = {}
) {
  let listener: ((message: unknown) => unknown) | undefined;
  let viewStateChanged: (() => void) | undefined;
  let requests = 0;
  const received: HostMessage[] = [];
  const post = vi.fn(
    setup.post ??
      (async (message: HostMessage) => {
        received.push(message);
        setup.onPost?.(message);
        return true;
      })
  );
  const webview = {
    onDidReceiveMessage(heard: (message: unknown) => unknown) {
      listener = heard;
      return { dispose: () => (listener = undefined) };
    },
    postMessage: post
  };
  const panel = {
    webview,
    visible: true,
    onDidChangeViewState(heard: () => void) {
      viewStateChanged = heard;
      return { dispose: () => (viewStateChanged = undefined) };
    }
  };
  const notifier = initRpcNotify(webview as never);
  const served = serveGraphPage(
    panel as never,
    {
      config: { gitPath: () => "git", ...setup.config } as Config,
      repoManager: {
        get: () => undefined,
        getRepos: () => ({}),
        updateHiddenRemotes: () => undefined,
        ...setup.repoManager
      } as RepoManager
    },
    setup.onReady ?? (() => {})
  );

  /** Deliver anything at all, resolving once whatever handles it is done. */
  const deliver = async (message: unknown) => {
    await listener?.(message);
  };
  /** The answer to the request with this id, if it has come. */
  const answerTo = <M extends RpcMethod>(id: string): Ending<M> | undefined => {
    for (const message of received) {
      if (message.kind === "rpc.response" && message.id === id) {
        return message.success
          ? { result: message.result as RpcMethodMap[M]["result"], error: null }
          : { result: null, error: message.error };
      }
    }
    return undefined;
  };

  return {
    received,
    post,
    deliver,
    answerTo,
    /** Send a request and resolve with its answer, or undefined when none was posted. */
    async request<M extends RpcMethod>(
      method: M,
      params: RpcMethodMap[M]["params"],
      id = `request-${++requests}`
    ): Promise<Ending<M> | undefined> {
      await deliver({ kind: "rpc.request", id, method, params });
      return answerTo<M>(id);
    },
    /** Run an action and resolve with why it failed, or null when it succeeded. */
    async act(
      repo: string,
      action: RpcMethodMap["git.action"]["params"]["action"],
      id?: string
    ): Promise<string | null | undefined> {
      const ending = await this.request("git.action", { repo, action }, id);
      return ending === undefined ? undefined : (ending.error?.message ?? null);
    },
    /** Have the request with this id stopped. */
    cancel: (id: string) => deliver({ kind: "rpc.cancel", id }),
    /** The payloads of the notifications with this name, in order. */
    notified<N extends RpcNotificationName>(name: N): RpcNotificationMap[N][] {
      return received.flatMap((message) =>
        message.kind === "rpc.notify" && message.name === name
          ? [message.message as RpcNotificationMap[N]]
          : []
      );
    },
    /** Hide the panel behind another tab, or show it again. */
    setVisible(visible: boolean) {
      panel.visible = visible;
      viewStateChanged?.();
    },
    /** Close the page, as its panel does. Notifications no longer reach it either. */
    close() {
      served.dispose();
      notifier.dispose();
    }
  };
}
