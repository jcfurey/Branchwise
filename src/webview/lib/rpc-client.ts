import type {
  RpcError,
  RpcMethod,
  RpcMethodMap,
  RpcNotification,
  RpcNotificationName,
  RpcRequest
} from "@/types";
import { shellText } from "@/webview/lib/shell-text";
import { vscode } from "@/webview/lib/vscode";

/** How long the host has to answer a `request`. */
const DEADLINE_MS = 30_000;

/**
 * The requests without a deadline. Each starts a flow of VS Code's own and is answered when it
 * ends: the person chooses an address and a folder, and a clone then takes as long as it takes, or
 * VS Code asks whether to open a site it does not trust. A deadline would report a clone that is
 * still running, or a question that is still open, as a failure.
 */
const WAITS_FOR_A_PERSON: ReadonlySet<RpcMethod> = new Set([
  "git.init",
  "git.clone",
  "folder.open",
  "url.open"
]);

const MALFORMED_RESPONSE = "Malformed response to an RPC request";

/** How a request ended: with its result, or with an error and no result. */
export type RpcAnswer<M extends RpcMethod> =
  | { result: RpcMethodMap[M]["result"]; error: null }
  | { result: null; error: RpcError };

/** A request that is waiting for its answer. */
export type RpcCall = {
  /** Have the host stop working on it. It is still answered, and may have finished anyway. */
  cancel(): void;
  /** Give it up: the host stops, and its answer is ignored. */
  drop(): void;
};

/** What becomes of a notification from the host. Its payload has not been checked. */
type NotificationHandler = (name: RpcNotificationName, message: unknown) => void;

type Fields = Record<string, unknown>;

/** What to do with the answers still awaited, by the id of the request. */
const waiting = new Map<string, (answer: RpcAnswer<RpcMethod>) => void>();

let listening = false;
let onNotification: NotificationHandler | undefined;

/**
 * Asks the page's host to do something, and delivers its answer. Nothing happens while this
 * module loads, as some tests load it without a DOM.
 */
export const rpcClient = {
  /** Start receiving answers, and notifications for `handler`, in place of any earlier one. */
  init(handler: NotificationHandler): void {
    onNotification = handler;
    listen();
  },

  /**
   * Send a request and hear how it ended, however long that takes. `settle` is called once, within
   * the message event that brings the answer, so that whatever it changes is there when the next
   * message arrives. A message that cannot be posted is answered with the error.
   */
  call<M extends RpcMethod>(
    method: M,
    params: RpcMethodMap[M]["params"],
    settle: (answer: RpcAnswer<M>) => void = () => {}
  ): RpcCall {
    // Ids are not counted from one: a page that reloads could receive its predecessor's answers.
    const id = crypto.randomUUID();
    const cancel = () => {
      if (waiting.has(id)) {
        vscode.postMessage({ kind: "rpc.cancel", id });
      }
    };
    // The entry is there before the message goes, as an answer may arrive while it is posted. The
    // host is trusted to match result and method.
    waiting.set(id, settle as (answer: RpcAnswer<RpcMethod>) => void);
    try {
      // Without a listener, the answer would be lost.
      listen();
      vscode.postMessage({ kind: "rpc.request", id, method, params } as RpcRequest);
    } catch (error: unknown) {
      // A message that cannot be cloned, for example. The host never saw the request.
      if (waiting.delete(id)) {
        settle({ result: null, error: { message: messageOf(error) } });
      }
    }
    return {
      cancel,
      drop() {
        cancel();
        waiting.delete(id);
      }
    };
  },

  /**
   * Send a request, and settle with its result or reject after the deadline, if the method has
   * one. A message that cannot be posted rejects the promise instead of throwing.
   */
  request<M extends RpcMethod>(
    method: M,
    params: RpcMethodMap[M]["params"]
  ): Promise<RpcMethodMap[M]["result"]> {
    return new Promise((resolve, reject) => {
      // Set before the message goes, which can already settle the request.
      const timeout = WAITS_FOR_A_PERSON.has(method)
        ? undefined
        : setTimeout(() => {
            call.drop();
            // Read now rather than when sent, so the text is whatever the shell carries then.
            reject(new Error(fillTemplate(shellText("rpcTimeout"), method)));
          }, DEADLINE_MS);
      const call = rpcClient.call(method, params, ({ result, error }) => {
        clearTimeout(timeout);
        if (error === null) {
          resolve(result);
        } else {
          reject(new Error(error.message));
        }
      });
    });
  }
};

/** Receive the host's messages for the rest of the page's life. */
function listen(): void {
  if (listening) {
    return;
  }
  // Each message is handled completely before `dispatchEvent` returns. An exception from one
  // leaves the listener in place for the next.
  window.addEventListener("message", (event: MessageEvent<unknown>) => {
    const data = event.data;
    if (!isFields(data) || typeof data.id !== "string") {
      return;
    }
    if (data.kind === "rpc.response") {
      answer(data.id, data);
    } else if (data.kind === "rpc.notify" && typeof data.name === "string" && "message" in data) {
      onNotification?.(data.name as RpcNotification["name"], data.message);
    }
  });
  // Only after the listener is in place, so that a failure is tried again.
  listening = true;
}

/**
 * Settle the request with this `id`. A response always settles its request, even when malformed,
 * so nobody waits for an answer that has come.
 */
function answer(id: string, response: Fields): void {
  const settle = waiting.get(id);
  if (settle === undefined) {
    // Never sent, already answered, or given up.
    return;
  }
  // Finish with the table first: the callback may send more messages, or throw.
  waiting.delete(id);
  if (response.success === true) {
    settle({ result: response.result as RpcMethodMap[RpcMethod]["result"], error: null });
  } else if (response.success === false && isError(response.error)) {
    settle({ result: null, error: response.error });
  } else {
    settle({ result: null, error: { message: MALFORMED_RESPONSE } });
  }
}

/** A plain object, as opposed to `null`, a primitive or an array. */
function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isError(value: unknown): value is RpcError {
  return isFields(value) && typeof value.message === "string";
}

/** Put the method name at every `{0}`, as it is: a function replacement expands no `$` patterns. */
function fillTemplate(template: string, method: string): string {
  return template.replaceAll("{0}", () => method);
}

function messageOf(value: unknown): string {
  return value instanceof Error ? value.message : String(value);
}
