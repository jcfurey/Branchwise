// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { RpcMethod } from "@/types";
import { rpcClient, type RpcAnswer } from "@/webview/lib/rpc-client";

import { answer, deliver, isCancelled, posted, refuse, type Sent } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";

// The client is loaded once for the whole file, so its waiting requests and its listener carry
// over from test to test, apart from the tests that load one of their own. Most never call
// `init`: a request listens by itself.

const DEADLINE = 30_000;
const TIMEOUT_TEXT = "Unanswered: {0}";
const MALFORMED = "Malformed response to an RPC request";

/** Exceptions thrown inside window listeners, which jsdom reports as window `error` events. */
const escaped: unknown[] = [];

function recordEscaped(event: ErrorEvent) {
  escaped.push(event.error);
  event.preventDefault();
}

beforeEach(() => {
  vscodeApi.postMessage.mockReset();
  escaped.length = 0;
  setTimeoutText(TIMEOUT_TEXT);
  window.addEventListener("error", recordEscaped);
  vi.useFakeTimers();
});

afterEach(() => {
  window.removeEventListener("error", recordEscaped);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/** The text on `<html>` that a timed-out request's error is made from; `undefined` removes it. */
function setTimeoutText(text: string | undefined) {
  if (text === undefined) {
    delete document.documentElement.dataset["rpcTimeout"];
  } else {
    document.documentElement.dataset["rpcTimeout"] = text;
  }
}

/** The request posted last, whatever its method. */
function lastSent<M extends RpcMethod>(): Sent<M> {
  const message = posted().findLast(({ kind }) => kind === "rpc.request");
  if (message === undefined) {
    throw new Error("Nothing was posted");
  }
  return message as Sent<M>;
}

/** Send a request with `call`: what was posted, how it can be stopped, and what it has heard. */
function start<M extends RpcMethod = "docs.open">(method = "docs.open" as M) {
  const settle = vi.fn<(answer: RpcAnswer<M>) => void>();
  const call = rpcClient.call(method, null as never, settle);
  return { call, settle, request: lastSent<M>() };
}

type Outcome = { settled: "pending" | "fulfilled" | "rejected"; value?: unknown };

/** Follows a promise without leaving a rejection unhandled. */
function watch(promise: Promise<unknown>): Outcome {
  const outcome: Outcome = { settled: "pending" };
  void promise.then(
    (value) => {
      outcome.settled = "fulfilled";
      outcome.value = value;
    },
    (reason: unknown) => {
      outcome.settled = "rejected";
      outcome.value = reason;
    }
  );
  return outcome;
}

/** The error `promise` rejects with; fulfilling fails the test. */
async function rejectionOf(promise: Promise<unknown>): Promise<Error> {
  return promise.then(
    (value) => {
      throw new Error(`Expected a rejection, but it fulfilled with ${String(value)}`);
    },
    (reason: unknown) => {
      expect(reason).toBeInstanceOf(Error);
      return reason as Error;
    }
  );
}

function oneMicrotask() {
  return Promise.resolve();
}

/** A page that has just loaded the client. */
async function loadClient() {
  vi.resetModules();
  return (await import("@/webview/lib/rpc-client")).rpcClient;
}

/** Counts the `message` listeners added to the window from now until the test ends. */
function countListeners() {
  const add = vi.spyOn(window, "addEventListener");
  return () => add.mock.calls.filter(([type]) => type === "message").length;
}

/** Have the next attempt to listen for messages fail. */
function refuseToListen(error: Error) {
  vi.spyOn(window, "addEventListener").mockImplementationOnce(() => {
    throw error;
  });
}

describe("a newly loaded client", () => {
  it("does nothing when it is loaded", async () => {
    const listeners = countListeners();

    await loadClient();

    expect(listeners()).toBe(0);
    expect(vscodeApi.postMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("listens once, for the handler given last", async () => {
    const client = await loadClient();
    const listeners = countListeners();
    const first = vi.fn();
    const second = vi.fn();
    const notification = { kind: "rpc.notify", id: "n", name: "view.refresh", message: null };

    expect(client.init(first)).toBeUndefined();
    deliver(notification);
    expect(client.init(second)).toBeUndefined();
    deliver(notification);

    expect(listeners()).toBe(1);
    expect(first).toHaveBeenCalledExactlyOnceWith("view.refresh", null);
    expect(second).toHaveBeenCalledExactlyOnceWith("view.refresh", null);
  });

  it("throws when it cannot listen, and tries again on the next call", async () => {
    const client = await loadClient();
    refuseToListen(new Error("install failed"));
    const handler = vi.fn();

    expect(() => client.init(handler)).toThrow("install failed");
    expect(client.init(handler)).toBeUndefined();
    expect(client.init(handler)).toBeUndefined();

    deliver({ kind: "rpc.notify", id: "n", name: "view.goTo", message: null });
    expect(handler).toHaveBeenCalledOnce();
  });

  it("listens before its first request is posted, so that the answer is not lost", async () => {
    const client = await loadClient();
    const listeners = countListeners();
    const listenersWhenPosted: number[] = [];
    vscodeApi.postMessage.mockImplementation(() => {
      listenersWhenPosted.push(listeners());
    });

    const outcome = watch(client.request("docs.open", null));
    answer(lastSent<"docs.open">(), true);
    client.init(() => {});
    void client.call("settings.open", null);

    expect(listenersWhenPosted).toEqual([1, 1]);
    expect(listeners()).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    await oneMicrotask();
    expect(outcome).toEqual({ settled: "fulfilled", value: true });
  });

  it("fails a request at once when it cannot listen, and the next request tries again", async () => {
    const client = await loadClient();
    refuseToListen(new Error("install failed"));

    await expect(client.request("docs.open", null)).rejects.toThrow("install failed");
    expect(vscodeApi.postMessage).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);

    const outcome = watch(client.request("docs.open", null));
    answer(lastSent<"docs.open">(), true);
    await oneMicrotask();
    expect(outcome.settled).toBe("fulfilled");
  });

  it("does not reuse an id after the page loads again", async () => {
    (await loadClient()).call("docs.open", null);
    (await loadClient()).call("docs.open", null);

    const [first, second] = posted();
    expect(first?.id).toEqual(expect.any(String));
    expect(second?.id).toEqual(expect.any(String));
    expect(second?.id).not.toBe(first?.id);
  });
});

describe("a request", () => {
  it("posts one message with its method and params, and starts its deadline at once", () => {
    const params = "3f9a2c1";

    const pending = rpcClient.request("clipboard.copy", params);

    expect(vi.getTimerCount()).toBe(1);
    expect(pending).toBeInstanceOf(Promise);
    expect(vscodeApi.postMessage).toHaveBeenCalledOnce();
    expect(vscodeApi.postMessage.mock.calls[0]).toHaveLength(1);
    expect(lastSent()).toEqual({
      kind: "rpc.request",
      id: expect.any(String),
      method: "clipboard.copy",
      params
    });
    expect(lastSent().params).toBe(params);
  });

  it("passes params and method on exactly as given, even ones the types refuse", () => {
    const unusual = { nested: ["kept", "as", "is"] };

    watch(rpcClient.request("clipboard.copy", unusual as unknown as string));
    expect(lastSent().params).toBe(unusual);

    watch(rpcClient.request("no.such.method" as RpcMethod, undefined as never));
    const unknown = lastSent();
    expect(unknown.method).toBe("no.such.method");
    expect(Object.hasOwn(unknown, "params")).toBe(true);
    expect(unknown.params).toBe(undefined);

    watch(rpcClient.request("settings.open", null));
    expect(Object.hasOwn(lastSent(), "params")).toBe(true);
    expect(lastSent().params).toBe(null);
  });

  it("settles by its own id when several are waiting, in whatever order the answers come", async () => {
    const earlier = watch(rpcClient.request("repo.scan", null));
    const earlierRequest = lastSent<"repo.scan">();
    const later = watch(rpcClient.request("repo.scan", null));
    const laterRequest = lastSent<"repo.scan">();
    const found = { repos: [{ name: "orchard", path: "/srv/checkouts/orchard" }] };

    expect(vscodeApi.postMessage).toHaveBeenCalledTimes(2);
    expect(laterRequest.id).not.toBe(earlierRequest.id);
    expect(vi.getTimerCount()).toBe(2);

    answer(laterRequest, found);
    expect(vi.getTimerCount()).toBe(1);
    await oneMicrotask();

    expect(later.settled).toBe("fulfilled");
    expect(later.value).toBe(found);
    expect(earlier.settled).toBe("pending");

    answer(earlierRequest, { repos: [] });
    await oneMicrotask();
    expect(earlier).toEqual({ settled: "fulfilled", value: { repos: [] } });
  });

  it("uses the API the page acquired when it loaded, even after init", () => {
    const acquisitions = vi.mocked(acquireVsCodeApi).mock.calls.length;
    expect(acquisitions).toBeGreaterThan(0);

    rpcClient.init(() => {});
    watch(rpcClient.request("walkthrough.open", null));
    watch(rpcClient.request("git.init", null));

    expect(vi.mocked(acquireVsCodeApi).mock.calls).toHaveLength(acquisitions);
    expect(vscodeApi.postMessage).toHaveBeenCalledTimes(2);
  });

  it("rejects a failure with a plain Error that carries only the host's text", async () => {
    const failure = rejectionOf(rpcClient.request("docs.open", null));

    refuse(lastSent(), "Unknown RPC method: docs.open", "cancelled");

    expect(vi.getTimerCount()).toBe(0);
    const error = await failure;
    expect(error.constructor).toBe(Error);
    expect(error.name).toBe("Error");
    expect(error.message).toBe("Unknown RPC method: docs.open");
    expect(Object.keys(error)).toEqual([]);
    expect("cause" in error).toBe(false);
  });
});

describe("an answer", () => {
  it("settles its call once, within the message event that brings it", () => {
    const { settle, request } = start();
    expect(settle).not.toHaveBeenCalled();

    answer(request, true);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: true, error: null });

    answer(request, false);
    refuse(request, "late");
    expect(settle).toHaveBeenCalledOnce();
    expect(escaped).toEqual([]);
  });

  it("brings a failure's text, even an empty one, and its code", () => {
    const failed = start();
    refuse(failed.request, "boom");
    expect(failed.settle).toHaveBeenCalledExactlyOnceWith({
      result: null,
      error: { message: "boom" }
    });

    const silent = start();
    refuse(silent.request, "");
    expect(silent.settle).toHaveBeenCalledWith({ result: null, error: { message: "" } });

    const stopped = start();
    refuse(stopped.request, "Stopped.", "cancelled");
    expect(stopped.settle).toHaveBeenCalledWith({
      result: null,
      error: { message: "Stopped.", code: "cancelled" }
    });
  });

  it("settles only the call it names, in any order", () => {
    const x = start();
    const y = start();

    answer(y.request, true);
    expect(y.settle).toHaveBeenCalledOnce();
    expect(x.settle).not.toHaveBeenCalled();

    refuse(x.request, "no");
    expect(x.settle).toHaveBeenCalledExactlyOnceWith({ result: null, error: { message: "no" } });
    expect(y.settle).toHaveBeenCalledOnce();
  });

  it("is ignored for an id that is not waiting", () => {
    const { settle } = start();

    expect(() => answer({ ...lastSent(), id: "zzz" }, true)).not.toThrow();

    expect(settle).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
  });

  it.each([
    ["null", { result: null }, null],
    ["undefined", { result: undefined }, undefined],
    ["no result, as when one was dropped in transit", {}, undefined],
    ["a result beside an error", { result: 1, error: { message: "e" } }, 1]
  ])("is a success whatever it brings: %s", async (_, fields, result) => {
    const { settle, request } = start();
    const outcome = watch(rpcClient.request("docs.open", null));

    deliver({ kind: "rpc.response", id: request.id, success: true, ...fields });
    deliver({ kind: "rpc.response", id: lastSent().id, success: true, ...fields });

    expect(settle).toHaveBeenCalledExactlyOnceWith({ result, error: null });
    await oneMicrotask();
    expect(outcome).toEqual({ settled: "fulfilled", value: result });
  });

  it("is a failure even when it also brings a result", () => {
    const { settle, request } = start();
    const error = { message: "e" };

    deliver({ kind: "rpc.response", id: request.id, success: false, result: 1, error });

    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: null, error });
  });

  it.each([
    ["an error that is a number", { success: false, error: 42 }],
    ["an error that is only a text", { success: false, error: "x" }],
    ["an error that is null", { success: false, error: null }],
    ["an error that is a list", { success: false, error: ["x"] }],
    ["an error without a message", { success: false, error: { code: "cancelled" } }],
    ["a message that is not a text", { success: false, error: { message: 42 } }],
    ["no error", { success: false }],
    ["no error but a result", { success: false, result: 1 }],
    ["`success` as a string", { success: "true", result: 1 }],
    ["`success` as a number", { success: 1, result: 1 }],
    ["no `success`", { result: 1 }]
  ])("that is malformed, with %s, fails at once instead of at the deadline", async (_, fields) => {
    const { settle, request } = start();
    const failure = rejectionOf(rpcClient.request("docs.open", null));

    deliver({ kind: "rpc.response", id: request.id, ...fields });
    deliver({ kind: "rpc.response", id: lastSent().id, ...fields });

    expect(vi.getTimerCount()).toBe(0);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: null, error: { message: MALFORMED } });
    const error = await failure;
    expect(error.constructor).toBe(Error);
    expect(error.message).toBe(MALFORMED);
  });

  it.each([
    ["an id that is a number", () => ({ kind: "rpc.response", id: 5, success: true, result: 1 })],
    ["no id", () => ({ kind: "rpc.response", success: true, result: 1 })],
    ["no kind", (id: string) => ({ id, success: true, result: 1 })],
    ["the request kind", (id: string) => ({ kind: "rpc.request", id, success: true, result: 1 })],
    ["the cancel kind", (id: string) => ({ kind: "rpc.cancel", id, success: true, result: 1 })],
    [
      "an unknown notification with the same id",
      (id: string) => ({ kind: "rpc.notify", id, name: "x", message: null })
    ],
    [
      "a known notification with the same id",
      (id: string) => ({ kind: "rpc.notify", id, name: "view.refresh", message: null })
    ],
    ["a string", () => "rpc.response"],
    ["null", () => null],
    ["a number", () => 3],
    ["an array", () => []],
    ["undefined", () => undefined]
  ])("is not seen in %s", (_, message) => {
    const { settle, request } = start();

    expect(() => deliver(message(request.id))).not.toThrow();

    expect(settle).not.toHaveBeenCalled();
    expect(escaped).toEqual([]);
    answer(request, true);
    expect(settle).toHaveBeenCalledOnce();
  });

  it("is over with before the callback runs, which may send and receive more", () => {
    const order: string[] = [];
    const r = start();
    const s = start();
    s.settle.mockImplementation(() => order.push("s"));
    r.settle.mockImplementation(() => {
      answer(r.request, false);
      r.call.cancel();
      answer(s.request, true);
      order.push("r");
    });

    answer(r.request, true);

    expect(r.settle).toHaveBeenCalledExactlyOnceWith({ result: true, error: null });
    expect(isCancelled(r.request)).toBe(false);
    expect(order).toEqual(["s", "r"]);
  });

  it("is handled even after the callback of another threw", () => {
    const failure = new Error("callback failed");
    const throwing = start();
    throwing.settle.mockImplementation(() => {
      throw failure;
    });
    const next = start();

    expect(() => answer(throwing.request, true)).not.toThrow();
    // The exception is reported like any other page error, not swallowed.
    expect(escaped).toEqual([failure]);

    answer(throwing.request, true);
    expect(throwing.settle).toHaveBeenCalledOnce();
    refuse(next.request, "next");
    expect(next.settle).toHaveBeenCalledWith({ result: null, error: { message: "next" } });
  });
});

describe("an answer that comes while the message is being posted", () => {
  beforeEach(() => {
    vscodeApi.postMessage.mockImplementationOnce((message: Sent<"settings.open">) => {
      answer(message, false);
    });
  });

  it("settles a call before `call` returns", () => {
    const { call, settle, request } = start("settings.open");

    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: false, error: null });
    call.drop();
    expect(isCancelled(request)).toBe(false);
  });

  it("settles a request", async () => {
    const outcome = watch(rpcClient.request("settings.open", null));

    await oneMicrotask();
    expect(outcome).toEqual({ settled: "fulfilled", value: false });
  });

  it("leaves no deadline behind", () => {
    watch(rpcClient.request("settings.open", null));

    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("stopping a call", () => {
  it("has the host stop, and still delivers the answer when it is cancelled", () => {
    const { call, settle, request } = start();

    call.cancel();
    expect(posted()).toEqual([request, { kind: "rpc.cancel", id: request.id }]);
    expect(settle).not.toHaveBeenCalled();

    refuse(request, "Stopped.", "cancelled");
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      result: null,
      error: { message: "Stopped.", code: "cancelled" }
    });
  });

  it("still delivers the result of work that had finished when it was cancelled", () => {
    const { call, settle, request } = start();

    call.cancel();
    answer(request, true);

    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: true, error: null });
  });

  it("has the host stop, and ignores the answer when it is dropped", () => {
    const { call, settle, request } = start();
    const other = start();

    call.drop();
    expect(isCancelled(request)).toBe(true);
    expect(isCancelled(other.request)).toBe(false);

    answer(request, true);
    expect(settle).not.toHaveBeenCalled();
    answer(other.request, true);
    expect(other.settle).toHaveBeenCalledOnce();
  });

  it("posts nothing more once it was answered or dropped", () => {
    const answered = start();
    answer(answered.request, true);
    const dropped = start();
    dropped.call.drop();
    vscodeApi.postMessage.mockClear();

    for (const { call } of [answered, dropped]) {
      call.cancel();
      call.drop();
    }

    expect(posted()).toEqual([]);
  });
});

describe("the deadline", () => {
  it("rejects with the page's own text for a timeout, in the page's language", async () => {
    setTimeoutText("La extensión no respondió: {0}");
    const failure = rejectionOf(rpcClient.request("clipboard.copy", "9e8d7c"));

    await vi.runAllTimersAsync();

    expect((await failure).message).toBe("La extensión no respondió: clipboard.copy");
  });

  it("falls exactly 30 seconds after the request, and a late answer does not undo it", async () => {
    const outcome = watch(rpcClient.request("docs.open", null));
    const request = lastSent<"docs.open">();

    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    expect(outcome.settled).toBe("pending");
    expect(isCancelled(request)).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    expect(outcome.settled).toBe("rejected");
    expect(outcome.value).toBeInstanceOf(Error);
    expect(vi.getTimerCount()).toBe(0);
    // Nobody waits for the work any more.
    expect(isCancelled(request)).toBe(true);
    const expired = outcome.value;

    answer(request, true);
    await oneMicrotask();
    expect(outcome.settled).toBe("rejected");
    expect(outcome.value).toBe(expired);
    expect(escaped).toEqual([]);
  });

  it("is cancelled by an answer that comes just before it", async () => {
    const outcome = watch(rpcClient.request("clipboard.copy", "x"));

    await vi.advanceTimersByTimeAsync(DEADLINE - 1);
    answer(lastSent<"clipboard.copy">(), true);

    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(DEADLINE * 2);
    expect(outcome).toEqual({ settled: "fulfilled", value: true });
  });

  it("is not set for a call, which waits however long the answer takes", async () => {
    const { settle, request } = start();
    expect(vi.getTimerCount()).toBe(0);

    await vi.advanceTimersByTimeAsync(DEADLINE * 20);
    expect(settle).not.toHaveBeenCalled();
    expect(isCancelled(request)).toBe(false);

    answer(request, true);
    expect(settle).toHaveBeenCalledExactlyOnceWith({ result: true, error: null });
  });

  it.each([
    ["git.clone", () => rpcClient.request("git.clone", null)],
    ["git.init", () => rpcClient.request("git.init", null)],
    ["folder.open", () => rpcClient.request("folder.open", null)],
    // VS Code asks before it opens a site it does not trust, and answers with the choice.
    ["url.open", () => rpcClient.request("url.open", "https://example.test/issues/1")]
  ] as const)(
    "is not set for %s, which takes as long as the person it asks",
    async (method, request) => {
      const outcome = watch(request());
      // Choosing an address and a folder, and then the clone itself, can take many minutes.
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(DEADLINE * 20);
      expect(outcome.settled).toBe("pending");

      answer(lastSent<typeof method>(), true);
      await oneMicrotask();
      expect(outcome).toEqual({ settled: "fulfilled", value: true });
      expect(escaped).toEqual([]);
    }
  );

  it("rejects with a plain Error that names the method", async () => {
    const failure = rejectionOf(rpcClient.request("docs.open", null));

    await vi.advanceTimersByTimeAsync(DEADLINE);

    expect(await failure).toMatchObject({ name: "Error", message: "Unanswered: docs.open" });
  });

  it("rejects with an empty message when the page carries no text for it", async () => {
    setTimeoutText(undefined);
    const failure = rejectionOf(rpcClient.request("clipboard.copy", "0c0ffee"));

    await vi.advanceTimersByTimeAsync(DEADLINE);

    expect((await failure).message).toBe("");
  });

  it("uses the text the page carries when the deadline falls, not when the request was sent", async () => {
    setTimeoutText("sent under {0}");
    const failure = rejectionOf(rpcClient.request("docs.open", null));

    setTimeoutText("expired under {0}");
    await vi.advanceTimersByTimeAsync(DEADLINE);

    expect((await failure).message).toBe("expired under docs.open");
  });

  it("gives every request a deadline of its own", async () => {
    const first = watch(rpcClient.request("docs.open", null));
    await vi.advanceTimersByTimeAsync(12_000);
    const second = watch(rpcClient.request("settings.open", null));

    await vi.advanceTimersByTimeAsync(DEADLINE - 12_000);
    expect(first.settled).toBe("rejected");
    expect(second.settled).toBe("pending");
    expect(vi.getTimerCount()).toBe(1);

    await vi.advanceTimersByTimeAsync(12_000 - 1);
    expect(second.settled).toBe("pending");

    await vi.advanceTimersByTimeAsync(1);
    expect(second.settled).toBe("rejected");
    expect((second.value as Error).message).toBe("Unanswered: settings.open");
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([
    ["{0} / {0}", "docs.open", "docs.open / docs.open"],
    ["nothing to fill in", "docs.open", "nothing to fill in"],
    ["{2} {0} $& {0}!", "settings.open", "{2} settings.open $& settings.open!"],
    ["said $&", "p$&q", "said $&"],
    ["said {0}", "p$&q", "said p$&q"],
    ["{0}", "$'$`$$", "$'$`$$"]
  ])("fills %j for method %j as %j", async (text, method, message) => {
    setTimeoutText(text);
    const failure = rejectionOf(rpcClient.request(method as "docs.open", null));

    await vi.advanceTimersByTimeAsync(DEADLINE);

    expect((await failure).message).toBe(message);
  });
});

describe("a message that cannot be posted", () => {
  /** Have the next message fail to go out. The mock records it although it throws. */
  function failToPost(thrown: unknown) {
    vscodeApi.postMessage.mockImplementationOnce(() => {
      throw thrown;
    });
  }

  it("settles its call with the error, once, without throwing", () => {
    failToPost(new Error("could not clone the message"));

    const { call, settle, request } = start();
    expect(settle).toHaveBeenCalledExactlyOnceWith({
      result: null,
      error: { message: "could not clone the message" }
    });

    answer(request, true);
    call.drop();
    expect(settle).toHaveBeenCalledOnce();
    expect(isCancelled(request)).toBe(false);
  });

  it("rejects with the error from posting, without throwing, and for good", async () => {
    const cloneFailure = new Error("could not clone the message");
    failToPost(cloneFailure);

    let outcome: Outcome | undefined;
    expect(() => {
      outcome = watch(rpcClient.request("clipboard.copy", "5b5b5b"));
    }).not.toThrow();
    await oneMicrotask();

    expect(outcome).toEqual({ settled: "rejected", value: cloneFailure });
    const reason = outcome?.value;

    // An answer to a message that never went out must change nothing.
    answer(lastSent<"clipboard.copy">(), true);
    await oneMicrotask();
    expect(outcome?.settled).toBe("rejected");
    expect(outcome?.value).toBe(reason);
    expect(escaped).toEqual([]);
  });

  it("leaves no deadline behind", () => {
    failToPost(new Error("could not clone the message"));

    watch(rpcClient.request("clipboard.copy", "5b5b5b"));

    expect(vi.getTimerCount()).toBe(0);
  });

  it("wraps something thrown that is not an Error", async () => {
    failToPost("the channel is closed");

    const error = await rejectionOf(rpcClient.request("clipboard.copy", "5b5b5b"));

    expect(error.message).toBe("the channel is closed");
  });
});
