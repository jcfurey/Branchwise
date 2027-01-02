// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, type Mock, vi } from "vitest";

import { browserHost } from "@/webview/lib/browser-host";

/** The program behind the page: what was posted to it, and the stream it answers `/events` with. */
let posts: Array<{ path: string; headers: Record<string, string>; body: unknown }>;
let stream: ReadableStreamDefaultController<Uint8Array>;
let answer: Mock<(path: string) => Promise<Response> | undefined>;
let receive: Mock<(message: unknown) => void>;

const write = (text: string) => stream.enqueue(new TextEncoder().encode(text));
const posted = (path: string) => posts.filter((post) => post.path === path);
const request = (id: string) =>
  ({ kind: "rpc.request", id, method: "repo.scan", params: null }) as const;
const refusal = (id: string) => ({
  kind: "rpc.response",
  id,
  success: false,
  error: { message: "Stopped" }
});

beforeEach(() => {
  sessionStorage.clear();
  document.documentElement.dataset["hostGone"] = "Stopped";
  location.hash = "#secret";
  posts = [];
  receive = vi.fn();
  answer = vi.fn();
  vi.stubGlobal("fetch", async (path: string, init: RequestInit) => {
    const headers = init.headers as Record<string, string>;
    posts.push({ path, headers, body: JSON.parse(init.body as string) });
    const special = answer(path);
    if (special !== undefined) {
      return await special;
    }
    switch (path) {
      case "/session":
        return Response.json({ session: "key" });
      case "/events":
        return new Response(
          new ReadableStream<Uint8Array>({ start: (controller) => void (stream = controller) })
        );
      default:
        return new Response(null, { status: 204 });
    }
  });
});
afterEach(() => vi.unstubAllGlobals());

/** A host whose stream is open. */
async function connected() {
  const host = browserHost();
  host.listen(receive);
  await vi.waitFor(() => expect(posted("/events")).toHaveLength(1));
  return host;
}

it("trades the token in its address for a key, and takes it out of the address", async () => {
  await connected();
  expect(posted("/session")[0]!.body).toEqual({ token: "secret" });
  expect(location.hash).toBe("");
  const { headers } = posted("/events")[0]!;
  expect(headers).toMatchObject({
    "X-Branchwise-Session": "key",
    "X-Branchwise-Page": expect.stringMatching(/^[\da-f-]{36}$/)
  });
});

it("keeps its key when it is loaded again, under another name", async () => {
  await connected();
  const first = posted("/events")[0]!.headers;
  posts = [];
  await connected();
  expect(posted("/session")).toEqual([]);
  const second = posted("/events")[0]!.headers;
  expect(second["X-Branchwise-Session"]).toBe("key");
  expect(second["X-Branchwise-Page"]).not.toBe(first["X-Branchwise-Page"]);
});

it("holds messages back until the program knows the page, then sends them in order", async () => {
  const host = browserHost();
  host.listen(receive);
  host.postMessage(request("1"));
  host.postMessage(request("2"));
  await vi.waitFor(() => expect(posted("/messages")).toHaveLength(1));
  expect(posts.map(({ path }) => path)).toEqual(["/session", "/events", "/messages"]);
  expect(posted("/messages")[0]!.body).toEqual([request("1"), request("2")]);
});

it("sends one post at a time, so that a cancel cannot overtake its request", async () => {
  const host = await connected();
  const first = Promise.withResolvers<Response>();
  answer.mockImplementation((path) => (path === "/messages" ? first.promise : undefined));
  host.postMessage(request("1"));
  await vi.waitFor(() => expect(posted("/messages")).toHaveLength(1));
  host.postMessage({ kind: "rpc.cancel", id: "1" });
  host.postMessage(request("2"));
  expect(posted("/messages")).toHaveLength(1);
  answer.mockReset();
  first.resolve(new Response(null, { status: 204 }));
  await vi.waitFor(() => expect(posted("/messages")).toHaveLength(2));
  expect(posted("/messages")[1]!.body).toEqual([{ kind: "rpc.cancel", id: "1" }, request("2")]);
});

it("receives each message whole, however the stream is cut", async () => {
  await connected();
  const text = JSON.stringify({ text: "grün ✓" });
  const bytes = new TextEncoder().encode(`\n${text}\n${text}\n`);
  for (const byte of bytes) {
    stream.enqueue(Uint8Array.of(byte));
  }
  await vi.waitFor(() => expect(receive).toHaveBeenCalledTimes(2));
  expect(receive).toHaveBeenLastCalledWith({ text: "grün ✓" });
});

it("answers every request itself once the program has gone", async () => {
  const host = await connected();
  host.postMessage(request("answered"));
  host.postMessage(request("waiting"));
  write('{"kind":"rpc.response","id":"answered","success":true,"result":null}\n');
  await vi.waitFor(() => expect(receive).toHaveBeenCalledOnce());
  receive.mockClear();
  stream.close();
  await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith(refusal("waiting")));
  const sent = posted("/messages").length;
  host.postMessage(request("late"));
  await vi.waitFor(() => expect(receive).toHaveBeenLastCalledWith(refusal("late")));
  expect(posted("/messages")).toHaveLength(sent);
});

it.each(["/session", "/events", "/messages"])(
  "answers every request itself when %s is refused",
  async (path) => {
    answer.mockImplementation((asked) =>
      asked === path ? Promise.resolve(new Response(null, { status: 403 })) : undefined
    );
    const host = browserHost();
    host.listen(receive);
    host.postMessage(request("1"));
    await vi.waitFor(() => expect(receive).toHaveBeenCalledExactlyOnceWith(refusal("1")));
  }
);

it("has the page look again when its window gets the focus, until the program has gone", async () => {
  await connected();
  window.dispatchEvent(new Event("focus"));
  expect(receive).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ kind: "rpc.notify", name: "view.refresh", message: null })
  );
  stream.close();
  await new Promise((resolve) => setTimeout(resolve));
  receive.mockClear();
  window.dispatchEvent(new Event("focus"));
  expect(receive).not.toHaveBeenCalled();
});

it("keeps its state in the tab, and works where the browser refuses to", () => {
  const host = browserHost();
  expect(host.getState()).toBeNull();
  host.setState({ tab: "reflog" });
  expect(browserHost().getState()).toEqual({ tab: "reflog" });
  const refuse = () => {
    throw new Error("refused");
  };
  vi.stubGlobal("sessionStorage", { getItem: refuse, setItem: refuse });
  expect(() => host.setState({})).not.toThrow();
  expect(host.getState()).toBeNull();
});
