// The page's side of the protocol as a test sees it: what the page has posted, and the answers and
// notifications of its host.
import type { RepositoryAction, RepositoryQuery, RepositoryQueryData } from "@/backend/types";
import type {
  PageMessage,
  RpcError,
  RpcMethod,
  RpcMethodMap,
  RpcNotificationMap,
  RpcNotificationName
} from "@/types";

import { vscodeApi } from "@tests/webview/setup";

/** A request of the page, as the very object it posted. */
export type Sent<M extends RpcMethod = RpcMethod> = {
  kind: "rpc.request";
  id: string;
  method: M;
  params: RpcMethodMap[M]["params"];
};

type QueryOf<K extends RepositoryQuery["kind"]> = Extract<RepositoryQuery, { kind: K }>;
type SentQuery<K extends RepositoryQuery["kind"]> = Sent<"git.query"> & {
  params: { repo: string; query: QueryOf<K> };
};

/** Everything the page has posted since the mock's record was last cleared, in order. */
export function posted(): PageMessage[] {
  return vscodeApi.postMessage.mock.calls.map((call) => call[0]);
}

/** The methods the page has called since then, in order. Cancels are left out. */
export function methods(): RpcMethod[] {
  return posted().flatMap((message) => (message.kind === "rpc.request" ? [message.method] : []));
}

/** Every call of `method` since then. */
export function sent<M extends RpcMethod>(method: M): Sent<M>[] {
  return posted().flatMap((message) =>
    message.kind === "rpc.request" && message.method === method ? [message as Sent<M>] : []
  );
}

/** The params of every call of `method` since then. */
export function paramsOf<M extends RpcMethod>(method: M): RpcMethodMap[M]["params"][] {
  return sent(method).map((request) => request.params);
}

function last<T>(items: T[], what: string): T {
  const item = items.at(-1);
  if (item === undefined) {
    throw new Error(`The page has sent no ${what}`);
  }
  return item;
}

/** The latest call of `method`. Throws when there is none. */
export function latest<M extends RpcMethod>(method: M): Sent<M> {
  return last(sent(method), method);
}

/** Every repository query of this kind since the record was last cleared. */
export function sentQueries<K extends RepositoryQuery["kind"]>(kind: K): SentQuery<K>[] {
  return sent("git.query").filter(({ params }) => params.query.kind === kind) as SentQuery<K>[];
}

/** The latest repository query of this kind. Throws when there is none. */
export function latestQuery<K extends RepositoryQuery["kind"]>(kind: K): SentQuery<K> {
  return last(sentQueries(kind), `${kind} query`);
}

/** Every Git action the page has asked for since then, each with the repository it is for. */
export function actions(): { repo: string; action: RepositoryAction }[] {
  return paramsOf("git.action");
}

/** Whether the page has had `request` stopped. */
export function isCancelled(request: { id: string }): boolean {
  return posted().some((message) => message.kind === "rpc.cancel" && message.id === request.id);
}

/** Have the page receive `data`, which it has dealt with by the time this returns. */
export function deliver(data: unknown): void {
  window.dispatchEvent(new MessageEvent("message", { data }));
}

/** Answer `request` with its result. */
export function answer<M extends RpcMethod>(
  request: Sent<M>,
  result: RpcMethodMap[M]["result"]
): void {
  deliver({ kind: "rpc.response", id: request.id, success: true, result });
}

/** Answer a repository query with its data. */
export function answerQuery(request: Sent<"git.query">, data: RepositoryQueryData): void {
  answer(request, data);
}

/** Answer `request` with a failure. */
export function refuse(request: { id: string }, message: string, code?: RpcError["code"]): void {
  const error: RpcError = code === undefined ? { message } : { message, code };
  deliver({ kind: "rpc.response", id: request.id, success: false, error });
}

/** Settle a Git action as the host does: with an error's text, or `null` when it succeeded. */
export function settle(request: Sent<"git.action">, error: string | null): void {
  if (error === null) {
    answer(request, null);
  } else {
    refuse(request, error);
  }
}

let notifications = 0;

/** Send the page a notification. */
export function notify<N extends RpcNotificationName>(
  name: N,
  message: RpcNotificationMap[N]
): void {
  deliver({ kind: "rpc.notify", id: `test-${++notifications}`, name, message });
}
