import * as l10n from "@vscode/l10n";

import type { RpcError, RpcMethod, RpcMethodMap, RpcResponse } from "@/types";

/** Where the page's messages come from and the answers go: a VS Code webview, for example. */
export type PageChannel = {
  onDidReceiveMessage(listener: (message: unknown) => unknown): { dispose(): unknown };
  postMessage(message: unknown): PromiseLike<unknown>;
};

export type RpcLog = Record<"debug" | "warn" | "error", (message: string, error?: unknown) => void>;

export type RpcContext = {
  /** Fires when the page cancels the request, or closes while a read is running. */
  signal: AbortSignal;
  /** Have `run` called once the request has been answered, if it succeeds. */
  afterAnswer(run: () => void): void;
};

type RpcResult<M extends RpcMethod> = RpcMethodMap[M]["result"];

/**
 * One handler per method, answering with that method's result. Params arrive unchecked from the
 * page. They are typed for the handlers that trust it; one that does not takes `unknown`.
 */
export type RpcHandlers<M extends RpcMethod = RpcMethod> = {
  readonly [K in M]: (
    params: RpcMethodMap[K]["params"],
    context: RpcContext
  ) => RpcResult<K> | Promise<RpcResult<K>>;
};

/**
 * What goes on after its page has closed. Stopping a push or a rebase halfway would do more harm
 * than an answer nobody reads.
 */
const OUTLIVES_PAGE: ReadonlySet<string> = new Set<RpcMethod>(["git.action"]);

const UNKNOWN_ERROR = "Unknown error";

/** A field of `message` that it holds itself, ignoring anything its prototype supplies. */
function ownField(message: object, key: string): unknown {
  return Object.hasOwn(message, key) ? (message as Record<string, unknown>)[key] : undefined;
}

type Incoming =
  | { kind: "request"; id: string; method: string; params: unknown }
  | { kind: "cancel"; id: string };

/** Read what the page posted. Anything that is not a request or a cancel yields undefined. */
function readMessage(message: unknown): Incoming | undefined {
  if (typeof message !== "object" || message === null) {
    return undefined;
  }
  const kind = ownField(message, "kind");
  const id = ownField(message, "id");
  if (typeof id !== "string") {
    return undefined;
  }
  if (kind === "rpc.cancel") {
    return { kind: "cancel", id };
  }
  const method = ownField(message, "method");
  // `method` may still name no handler.
  return kind === "rpc.request" && typeof method === "string" && Object.hasOwn(message, "params")
    ? { kind: "request", id, method, params: ownField(message, "params") }
    : undefined;
}

/**
 * The text the page shows for a thrown value: its string `message` when it has one (this covers
 * errors from another realm too), otherwise the value converted to a string.
 */
function describeError(thrown: unknown): string {
  try {
    if (
      ((typeof thrown === "object" && thrown !== null) || typeof thrown === "function") &&
      "message" in thrown &&
      typeof thrown.message === "string"
    ) {
      return thrown.message;
    }
    return String(thrown);
  } catch {
    // For example an object whose `toString` throws; the request must still be answered.
    return UNKNOWN_ERROR;
  }
}

function resultResponse(id: string, result: unknown): RpcResponse {
  // The handler table ties each result to its method. JSON drops a key whose value is
  // undefined and the page ignores a success without `result`, so undefined goes as null.
  return {
    kind: "rpc.response",
    id,
    success: true,
    result: (result ?? null) as RpcResult<RpcMethod>
  };
}

function errorResponse(id: string, error: RpcError): RpcResponse {
  return { kind: "rpc.response", id, success: false, error };
}

/**
 * Answer the requests that arrive on `channel`, each with one response from the handler of its
 * method, until the result is disposed. A handler runs within the call that delivers its request.
 */
export function serveRpc(
  channel: PageChannel,
  handlers: RpcHandlers,
  log: RpcLog
): { dispose(): void } {
  const table = handlers as Readonly<
    Record<string, (params: unknown, context: RpcContext) => unknown>
  >;
  const running = new Map<string, { method: string; controller: AbortController }>();
  let disposed = false;

  /** Post a response; a closed page drops it. Throws when delivery fails. */
  const post = async (method: string, response: RpcResponse) => {
    if (disposed) {
      log.debug(`Drop RPC response: ${method} (${response.id}); the view is closed`);
      return;
    }
    await channel.postMessage(response);
    const outcome = response.success ? "success" : "failure";
    log.debug(`Sent RPC response: ${method} (${response.id}), ${outcome}`);
  };

  /** Post a failure response, logging rather than throwing when it cannot be delivered. */
  const postFailure = async (method: string, id: string, error: RpcError) => {
    try {
      await post(method, errorResponse(id, error));
    } catch (deliveryError) {
      log.error(`Could not deliver the RPC failure for ${method} (${id})`, deliveryError);
    }
  };

  const answer = async (id: string, method: string, params: unknown) => {
    log.debug(`Receive RPC request: ${method} (${id})`);
    // Only the table's own properties count, so `toString` is no method.
    const handler = Object.hasOwn(table, method) ? table[method] : undefined;
    if (handler === undefined) {
      log.warn(`Refuse RPC request ${id}: unknown method ${method}`);
      await postFailure(method, id, { message: `Unknown RPC method: ${method}` });
      return;
    }

    const request = { method, controller: new AbortController() };
    const { signal } = request.controller;
    running.set(id, request);
    const after: (() => void)[] = [];
    let result: unknown;
    try {
      result = await handler(params, { signal, afterAnswer: (run) => after.push(run) });
    } catch (thrown) {
      if (signal.aborted) {
        // Whatever the handler failed with came of being stopped.
        await postFailure(method, id, {
          message: l10n.t("The Git operation was cancelled."),
          code: "cancelled"
        });
        return;
      }
      if (method.startsWith("git.")) {
        // Git refuses things as a matter of course, and its text can quote a remote's address.
        // The page shows it; the log only says that it happened.
        log.debug(`RPC method ${method} failed (${id})`);
      } else {
        log.error(`RPC method ${method} failed (${id})`, thrown);
      }
      await postFailure(method, id, { message: describeError(thrown) });
      return;
    } finally {
      if (running.get(id) === request) {
        running.delete(id);
      }
    }

    try {
      await post(method, resultResponse(id, result));
    } catch (deliveryError) {
      // Typically a result JSON cannot carry. Say so rather than leave the page waiting.
      log.error(`Could not deliver the RPC result for ${method} (${id})`, deliveryError);
      await postFailure(method, id, { message: describeError(deliveryError) });
    }
    after.forEach((run) => run());
  };

  const listener = channel.onDidReceiveMessage(async (data) => {
    const message = disposed ? undefined : readMessage(data);
    if (message?.kind === "cancel") {
      running.get(message.id)?.controller.abort();
    } else if (message !== undefined) {
      await answer(message.id, message.method, message.params);
    }
  });

  return {
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      listener.dispose();
      for (const { method, controller } of running.values()) {
        if (!OUTLIVES_PAGE.has(method)) {
          controller.abort();
        }
      }
    }
  };
}
