import { runInNewContext } from "node:vm";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { type RpcContext, type RpcHandlers, serveRpc } from "@/backend/rpcServer";

const handler = () => vi.fn<(params: unknown, context: RpcContext) => unknown>();

/** One method about the editor, and two about Git: a read, and the action that outlives its page. */
const scan = handler();
const read = handler();
const action = handler();
const handlers = {
  "repo.scan": scan,
  "git.commits": read,
  "git.action": action
} as unknown as RpcHandlers;

const log = { debug: vi.fn(), warn: vi.fn(), error: vi.fn() };

/** Everything logged, with the text of the errors that came along. */
const logged = () =>
  [log.debug, log.warn, log.error].flatMap(({ mock }) => mock.calls.flat().map(String)).join("\n");

beforeEach(() => {
  vi.resetAllMocks();
});

/** Serve a page that the test speaks for. */
function serve(receives: (message: unknown) => Promise<boolean> = async () => true) {
  let listener: ((message: unknown) => unknown) | undefined;
  const unsubscribe = vi.fn();
  const onDidReceiveMessage = vi.fn((heard: (message: unknown) => unknown) => {
    listener = heard;
    return { dispose: unsubscribe };
  });
  const postMessage = vi.fn(receives);
  const server = serveRpc({ onDidReceiveMessage, postMessage }, handlers, log);
  return {
    server,
    unsubscribe,
    onDidReceiveMessage,
    postMessage,
    posted: () => postMessage.mock.calls.map(([message]) => message),
    /** Deliver `message`, even to a listener that was removed. */
    receive: (message: unknown) => listener!(message)
  };
}

const request = (method: string, id = "1", params: unknown = null) => ({
  kind: "rpc.request",
  id,
  method,
  params
});
const scanRequest = (id = "1", params: unknown = null) => request("repo.scan", id, params);
const cancel = (id: string) => ({ kind: "rpc.cancel", id });

const success = (result: unknown, id = "1") => ({
  kind: "rpc.response",
  id,
  success: true,
  result
});
const failure = (message: string, id = "1") => ({
  kind: "rpc.response",
  id,
  success: false,
  error: { message }
});
const cancelled = (id = "1") => ({
  kind: "rpc.response",
  id,
  success: false,
  error: { message: "The Git operation was cancelled.", code: "cancelled" }
});

/** Work that goes on until its signal fires, and then fails as a stopped Git process does. */
const untilStopped = (_params: unknown, { signal }: RpcContext) =>
  new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("process killed")), { once: true });
  });

/** The signal that the latest call of `method` was given. */
const signalOf = (method: typeof read) => method.mock.lastCall![1].signal;

describe("handler results", () => {
  it("answer a known method", async () => {
    scan.mockResolvedValueOnce({ repos: [] });
    const page = serve();
    await page.receive(scanRequest());
    expect(page.posted()).toEqual([success({ repos: [] })]);
  });

  it("come from a handler given the request's params, within the delivering call", async () => {
    const params = { a: 1 };
    scan.mockResolvedValueOnce(true);
    const delivered = serve().receive(scanRequest("1", params));
    expect(scan).toHaveBeenCalledExactlyOnceWith(params, {
      signal: expect.any(AbortSignal),
      afterAnswer: expect.any(Function)
    });
    expect(scan.mock.calls[0]?.[0]).toBe(params);
    await delivered;
  });

  it("are waited for, so the delivery settles once the request is answered", async () => {
    const work = Promise.withResolvers<string>();
    scan.mockReturnValueOnce(work.promise);
    const page = serve();
    let settled = false;
    const delivered = Promise.resolve(page.receive(scanRequest())).then(() => {
      settled = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    work.resolve("done");
    await delivered;
    expect(page.posted()).toEqual([success("done")]);
  });

  it("may be returned without a promise", async () => {
    scan.mockReturnValueOnce({ repos: [] });
    const page = serve();
    await page.receive(scanRequest());
    expect(page.posted()).toEqual([success({ repos: [] })]);
  });

  it.each([false, 0, "", null])("are a success when they are the falsy %j", async (value) => {
    scan.mockResolvedValueOnce(value);
    const page = serve();
    await page.receive(scanRequest());
    expect(page.posted()).toStrictEqual([success(value)]);
  });

  it.each([
    ["resolves", () => Promise.resolve(undefined)],
    ["returns", () => undefined]
  ])("are null when the handler %s undefined, so they survive JSON", async (_how, run) => {
    scan.mockImplementationOnce(run);
    const page = serve();
    await page.receive(scanRequest());
    expect(page.posted()).toStrictEqual([success(null)]);
    expect(JSON.parse(JSON.stringify(page.posted()[0]))).toHaveProperty("result", null);
  });

  it("log neither a warning nor an error", async () => {
    scan.mockResolvedValueOnce({ repos: [] });
    await serve().receive(scanRequest());
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
  });

  it("are never logged, and neither are params", async () => {
    scan.mockResolvedValueOnce("secret result");
    await serve().receive(scanRequest("1", "secret params"));
    expect(logged()).toContain("repo.scan");
    expect(logged()).not.toContain("secret");
  });
});

describe("what a handler leaves for after its answer", () => {
  it("runs once the answer has been posted", async () => {
    const steps: string[] = [];
    action.mockImplementationOnce((_params, { afterAnswer }) => {
      afterAnswer(() => steps.push("after"));
      return null;
    });
    const page = serve(async () => {
      steps.push("answer");
      return true;
    });
    await page.receive(request("git.action"));
    expect(steps).toEqual(["answer", "after"]);
  });

  it("runs although the page has closed", async () => {
    const after = vi.fn();
    const work = Promise.withResolvers<null>();
    action.mockImplementationOnce((_params, { afterAnswer }) => {
      afterAnswer(after);
      return work.promise;
    });
    const page = serve();
    const answered = page.receive(request("git.action"));
    page.server.dispose();
    work.resolve(null);
    await answered;
    expect(page.postMessage).not.toHaveBeenCalled();
    expect(after).toHaveBeenCalledOnce();
  });

  it("does not run when the request fails", async () => {
    const after = vi.fn();
    action.mockImplementationOnce((_params, { afterAnswer }) => {
      afterAnswer(after);
      throw new Error("refused");
    });
    await serve().receive(request("git.action"));
    expect(after).not.toHaveBeenCalled();
  });
});

describe("handler failures", () => {
  it("are answered and logged for a synchronous throw as for a rejection", async () => {
    scan.mockImplementationOnce(() => {
      throw new Error("sync");
    });
    const page = serve();
    await expect(page.receive(scanRequest())).resolves.toBeUndefined();
    expect(page.posted()).toEqual([failure("sync")]);
    expect(log.error).toHaveBeenCalledOnce();
    expect(log.error.mock.calls[0]?.[0]).toContain("repo.scan");
  });

  const foreignError: unknown = runInNewContext('new Error("far")');

  it.each([
    ["an Error", new Error("scan failed"), "scan failed"],
    ["a TypeError", new TypeError("tt"), "tt"],
    ["an AggregateError", new AggregateError([new Error("inner")], "agg"), "agg"],
    ["an Error without a message", new Error(""), ""],
    ["an Error from another realm", foreignError, "far"],
    ["a plain object with a message", { message: "x" }, "x"],
    ["an object whose message is not a string", { message: 5 }, "[object Object]"],
    ["a string", "plain failure", "plain failure"],
    ["a number", 42, "42"],
    ["null", null, "null"],
    ["undefined", undefined, "undefined"],
    ["a symbol", Symbol("s"), "Symbol(s)"],
    ["an object with its own toString", { toString: () => "custom" }, "custom"]
  ])("describe %s by its message or its string form", async (_name, thrown, text) => {
    scan.mockRejectedValueOnce(thrown);
    const page = serve();
    await page.receive(scanRequest());
    expect(page.posted()).toEqual([failure(text)]);
    expect(log.error).toHaveBeenCalledOnce();
    expect(log.error.mock.calls[0]?.[1]).toBe(thrown);
  });

  it("use the message of an error from another realm, which is no local Error", () => {
    expect(foreignError instanceof Error).toBe(false);
    expect(String(foreignError)).toBe("Error: far");
  });

  it.each([
    [
      "a toString that throws",
      {
        toString: () => {
          throw new Error("no string");
        }
      }
    ],
    ["no toString at all", Object.create(null) as object]
  ])("are an unknown error for a thrown value with %s", async (_name, thrown) => {
    scan.mockRejectedValueOnce(thrown);
    const page = serve();
    await expect(page.receive(scanRequest("x"))).resolves.toBeUndefined();
    expect(page.posted()).toEqual([failure("Unknown error", "x")]);
    expect(log.error).toHaveBeenCalledOnce();
  });

  it.each([
    ["git.commits", read],
    ["git.action", action]
  ])("of %s reach the page, but none of Git's text reaches the log", async (method, run) => {
    const text = "fatal: unable to access 'https://me:secret@example.invalid/r.git/'";
    run.mockRejectedValueOnce(new Error(text));
    const page = serve();
    await page.receive(request(method, "g"));
    expect(page.posted()).toEqual([failure(text, "g")]);
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenCalledWith(`RPC method ${method} failed (g)`);
    expect(logged()).not.toContain("secret");
  });
});

describe("unknown methods", () => {
  it.each([
    "repo.missing",
    "toString",
    "__proto__",
    "constructor",
    "hasOwnProperty",
    "",
    "REPO.SCAN",
    " repo.scan"
  ])("are refused with a warning, matching names exactly: %j", async (method) => {
    const page = serve();
    await page.receive(request(method));
    expect(page.posted()).toEqual([failure(`Unknown RPC method: ${method}`)]);
    expect(scan).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe("which messages are requests", () => {
  const inheriting = (inherited: object, own: object) =>
    Object.assign(Object.create(inherited) as object, own);

  it.each<[string, unknown]>([
    ["null", null],
    ["undefined", undefined],
    ["a number", 3],
    ["a string", "repo.scan"],
    ["an array", ["rpc.request"]],
    ["another protocol's message", { command: "repo.scan" }],
    ["a notification", { kind: "rpc.notify", id: "1", name: "repo.rescan", message: null }],
    ["a response", { kind: "rpc.response", id: "1", method: "repo.scan", params: null }],
    ["a bare kind", { kind: "rpc.request" }],
    ["a numeric id", { ...scanRequest(), id: 1 }],
    ["a numeric method", { ...scanRequest(), method: 5 }],
    ["a request without params", { kind: "rpc.request", id: "1", method: "repo.scan" }],
    ["a request whose fields are all inherited", Object.create(scanRequest()) as object],
    [
      "a request whose params are inherited",
      inheriting({ params: null }, { kind: "rpc.request", id: "1", method: "repo.scan" })
    ],
    [
      "a request whose id is inherited",
      inheriting({ id: "1" }, { kind: "rpc.request", method: "repo.scan", params: null })
    ],
    ["a cancel without an id", { kind: "rpc.cancel" }]
  ])("ignores %s without posting, calling or logging", async (_name, message) => {
    const page = serve();
    await expect(page.receive(message)).resolves.toBeUndefined();
    expect(page.postMessage).not.toHaveBeenCalled();
    expect(scan).not.toHaveBeenCalled();
    expect(logged()).toBe("");
  });

  it.each([
    ["an empty id", scanRequest(""), ""],
    ["undefined params", { ...scanRequest(), params: undefined }, "1"],
    ["an extra property", { ...scanRequest(), extra: true }, "1"]
  ])("answers a request with %s", async (_name, message, id) => {
    scan.mockResolvedValueOnce("ok");
    const page = serve();
    await page.receive(message);
    expect(page.posted()).toEqual([success("ok", id)]);
  });
});

describe("responses", () => {
  it("carry exactly the protocol's keys", async () => {
    scan.mockResolvedValueOnce("ok").mockRejectedValueOnce(new Error("no"));
    const page = serve();
    await page.receive(scanRequest("1"));
    await page.receive(scanRequest("2"));
    await page.receive(request("repo.missing"));
    expect(page.posted().map((message) => Object.keys(message as object).toSorted())).toEqual([
      ["id", "kind", "result", "success"],
      ["error", "id", "kind", "success"],
      ["error", "id", "kind", "success"]
    ]);
  });

  it.each([
    ["a success", () => Promise.resolve("ok"), scanRequest()],
    ["a handler failure", () => Promise.reject(new Error("no")), scanRequest()],
    ["an unknown-method refusal", () => undefined, request("repo.missing")]
  ])("are followed by a debug entry once %s is posted", async (_name, run, message) => {
    scan.mockImplementation(run);
    const page = serve();
    await page.receive(message);
    expect(log.debug).toHaveBeenCalledTimes(2);
    const postedAt = page.postMessage.mock.invocationCallOrder[0] ?? Infinity;
    expect(log.debug.mock.invocationCallOrder[1]).toBeGreaterThan(postedAt);
  });

  it("are posted in the order handlers finish", async () => {
    const slow = Promise.withResolvers<string>();
    scan.mockReturnValueOnce(slow.promise).mockResolvedValueOnce("fast");
    const page = serve();
    const first = page.receive(scanRequest("1"));
    await page.receive(scanRequest("2"));
    expect(page.posted()).toEqual([success("fast", "2")]);
    slow.resolve("slow");
    await first;
    expect(page.posted()).toEqual([success("fast", "2"), success("slow", "1")]);
  });

  it("answer every request that shares an id", async () => {
    scan.mockResolvedValueOnce("a").mockResolvedValueOnce("b");
    const page = serve();
    await Promise.all([page.receive(scanRequest("dup")), page.receive(scanRequest("dup"))]);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(page.posted()).toEqual([success("a", "dup"), success("b", "dup")]);
  });

  it("are not retried when the page's host reports one undelivered", async () => {
    scan.mockResolvedValueOnce("ok");
    const page = serve(async () => false);
    await page.receive(scanRequest("f"));
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(log.error).not.toHaveBeenCalled();
  });
});

describe("delivery failures", () => {
  it.each([
    ["rejects", () => Promise.reject(new Error("post failed"))],
    [
      "throws",
      () => {
        throw new Error("post failed");
      }
    ]
  ])(
    "replace an undeliverable result with a failure for the same id when the post %s",
    async (_how, fail) => {
      scan.mockResolvedValueOnce("value");
      const page = serve();
      page.postMessage.mockImplementationOnce(fail);
      await expect(page.receive(scanRequest())).resolves.toBeUndefined();
      expect(page.posted()).toEqual([success("value"), failure("post failed")]);
      expect(log.error).toHaveBeenCalledOnce();
      const [entry, detail] = log.error.mock.calls[0] ?? [];
      expect(entry).toMatch(/deliver/i);
      expect(entry).toContain("repo.scan");
      expect(detail).toEqual(new Error("post failed"));
    }
  );

  const dead = () => Promise.reject(new Error("post dead"));

  it("are logged, not thrown, when the fallback failure cannot be delivered either", async () => {
    scan.mockResolvedValueOnce("value");
    const page = serve(dead);
    await expect(page.receive(scanRequest())).resolves.toBeUndefined();
    expect(page.postMessage).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledTimes(2);
  });

  it("are logged, not thrown, when a handler failure cannot be delivered", async () => {
    scan.mockRejectedValueOnce(new Error("x"));
    const page = serve(dead);
    await expect(page.receive(scanRequest())).resolves.toBeUndefined();
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledTimes(2);
    expect(log.error.mock.calls[1]?.[1]).toEqual(new Error("post dead"));
  });

  it("are logged, not thrown, when an unknown-method refusal cannot be delivered", async () => {
    const page = serve(dead);
    await expect(page.receive(request("repo.missing"))).resolves.toBeUndefined();
    expect(page.postMessage).toHaveBeenCalledOnce();
    expect(log.warn).toHaveBeenCalledOnce();
    expect(log.error).toHaveBeenCalledOnce();
  });
});

describe("a cancel", () => {
  it("stops the request with its id and no other, which is answered as cancelled", async () => {
    read.mockImplementationOnce(untilStopped).mockImplementationOnce(untilStopped);
    const page = serve();
    const first = page.receive(request("git.commits", "first"));
    const firstSignal = signalOf(read);
    const second = page.receive(request("git.commits", "second"));
    const secondSignal = signalOf(read);

    await page.receive(cancel("first"));
    await first;
    expect([firstSignal.aborted, secondSignal.aborted]).toEqual([true, false]);
    expect(page.posted()).toEqual([cancelled("first")]);

    await page.receive(cancel("second"));
    await second;
    expect(page.posted()).toEqual([cancelled("first"), cancelled("second")]);
  });

  it("stops an action too, and is no failure worth a warning or an error", async () => {
    action.mockImplementationOnce(untilStopped);
    const page = serve();
    const acting = page.receive(request("git.action", "a"));
    await page.receive(cancel("a"));
    await acting;
    expect(page.posted()).toEqual([cancelled("a")]);
    expect(log.warn).not.toHaveBeenCalled();
    expect(log.error).not.toHaveBeenCalled();
    expect(logged()).not.toContain("process killed");
  });

  it("leaves a success alone when the handler finishes despite it", async () => {
    const work = Promise.withResolvers<string>();
    action.mockReturnValueOnce(work.promise);
    const page = serve();
    const acting = page.receive(request("git.action"));
    await page.receive(cancel("1"));
    expect(signalOf(action).aborted).toBe(true);
    work.resolve("done");
    await acting;
    expect(page.posted()).toEqual([success("done")]);
  });

  it("does nothing for an id that is unknown or finished", async () => {
    const work = Promise.withResolvers<string>();
    read.mockResolvedValueOnce("done").mockReturnValueOnce(work.promise);
    const page = serve();
    await page.receive(cancel("1"));
    await page.receive(request("git.commits"));
    const finished = signalOf(read);
    await page.receive(cancel("1"));
    expect(finished.aborted).toBe(false);

    // Neither cancel was kept for a later request with the same id.
    const again = page.receive(request("git.commits"));
    expect(signalOf(read).aborted).toBe(false);
    work.resolve("again");
    await again;
    expect(page.posted()).toEqual([success("done"), success("again")]);
  });
});

describe("serving a page", () => {
  it("registers one listener, with the listener alone, and does nothing else", () => {
    const page = serve();
    expect(Object.keys(page.server)).toEqual(["dispose"]);
    expect(page.onDidReceiveMessage).toHaveBeenCalledExactlyOnceWith(expect.any(Function));
    expect(page.postMessage).not.toHaveBeenCalled();
    expect(logged()).toBe("");
  });

  it("removes the listener once, however often it is disposed", () => {
    const page = serve();
    expect(page.unsubscribe).not.toHaveBeenCalled();
    page.server.dispose();
    page.server.dispose();
    expect(page.unsubscribe).toHaveBeenCalledOnce();
  });

  it("ignores requests delivered after disposal", async () => {
    const page = serve();
    page.server.dispose();
    await expect(page.receive(scanRequest())).resolves.toBeUndefined();
    expect(scan).not.toHaveBeenCalled();
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  it.each([
    ["resolves", (work: PromiseWithResolvers<unknown>) => work.resolve("late")],
    ["rejects", (work: PromiseWithResolvers<unknown>) => work.reject(new Error("late"))]
  ])("posts nothing when an in-flight handler %s after disposal", async (_how, settle) => {
    const work = Promise.withResolvers<unknown>();
    scan.mockReturnValueOnce(work.promise);
    const page = serve();
    const answered = page.receive(scanRequest());
    page.server.dispose();
    settle(work);
    await expect(answered).resolves.toBeUndefined();
    expect(scan).toHaveBeenCalledOnce();
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  it("stops its reads at disposal, but lets an action go on and drops its answer", async () => {
    const pushing = Promise.withResolvers<null>();
    read.mockImplementationOnce(untilStopped);
    action.mockReturnValueOnce(pushing.promise);
    const page = serve();
    const reading = page.receive(request("git.commits", "r"));
    const acting = page.receive(request("git.action", "a"));

    page.server.dispose();
    expect(signalOf(read).aborted).toBe(true);
    await reading;
    // A page that is gone cannot stop the action any more either.
    await page.receive(cancel("a"));
    expect(signalOf(action).aborted).toBe(false);
    pushing.resolve(null);
    await acting;

    expect(page.postMessage).not.toHaveBeenCalled();
    expect(log.debug).toHaveBeenLastCalledWith(expect.stringMatching(/git\.action \(a\).*closed/));
    expect(log.error).not.toHaveBeenCalled();
  });

  it("is independent of other pages", async () => {
    scan.mockResolvedValueOnce("ok").mockResolvedValueOnce("ok");
    const a = serve();
    const b = serve();
    await a.receive(scanRequest("1"));
    expect(a.postMessage).toHaveBeenCalledOnce();
    expect(b.postMessage).not.toHaveBeenCalled();
    b.server.dispose();
    await a.receive(scanRequest("2"));
    expect(a.postMessage).toHaveBeenCalledTimes(2);
  });
});
