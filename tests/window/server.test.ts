import { writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";

import { afterEach, beforeEach, expect, it, type Mock, vi } from "vitest";

import type { PageChannel } from "@/backend/rpcServer";
import { startWindowServer, type WindowServer } from "@/window/server";

import { sandbox } from "@tests/backend/sandbox";

const box = sandbox();
let server: WindowServer;
let origin: string;
let token: string;
let channels: PageChannel[];
let disposed: Mock<() => void>;
let onPages: Mock<(open: number) => void>;

beforeEach(async () => {
  disposed = vi.fn();
  onPages = vi.fn();
  const script = path.join(box.folder(), "page.js");
  writeFileSync(script, "let page;");
  channels = [];
  server = await startWindowServer({
    files: { "web.min.js": { path: script, type: "text/javascript" } },
    shell: (languages) => `<p>${languages}</p>`,
    connect(channel) {
      channels.push(channel);
      return { dispose: disposed };
    },
    onPages
  });
  const url = new URL(server.url);
  origin = url.origin;
  token = url.hash.slice(1);
});
afterEach(() => {
  vi.useRealTimers();
  server.close();
});

type Answer = {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  text: string;
};

/** A request exactly as given, which `fetch` would not allow for some of these headers. */
function send(target: string, { method = "GET", headers = {}, body = "" } = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const setHost = !("Host" in headers);
    const { hostname, port } = new URL(origin);
    request({ hostname, port, path: target, method, headers, setHost }, (response) => {
      let text = "";
      response.on("data", (chunk) => (text += chunk));
      response.on("end", () =>
        resolve({ status: response.statusCode!, headers: response.headers, text })
      );
    })
      .on("error", reject)
      .end(body);
  });
}

const json = () => ({ "Content-Type": "application/json", Origin: origin });
const post = (target: string, headers: Record<string, string>, body: unknown) =>
  send(target, { method: "POST", headers, body: JSON.stringify(body) });

/** The headers of a page that took the token. */
async function openSession(page = "one") {
  const { text } = await post("/session", json(), { token });
  const { session } = JSON.parse(text) as { session: string };
  return { ...json(), "X-Branchwise-Session": session, "X-Branchwise-Page": page };
}

/** Open the page of `headers` and collect the messages it is sent. */
function openPage(headers: Record<string, string>) {
  const received: unknown[] = [];
  return new Promise<{ received: unknown[]; close(): void }>((resolve, reject) => {
    const page = request(`${origin}/events`, { method: "POST", headers }, (response) => {
      response.on("error", () => {});
      response.on("data", (chunk: Buffer) => {
        for (const line of chunk.toString().split("\n").filter(Boolean)) {
          received.push(JSON.parse(line));
        }
      });
      resolve({ received, close: () => page.destroy() });
    });
    page.on("error", reject).end("null");
  });
}

it("serves the page in the browser's language, and only the files it names", async () => {
  const page = await send("/", { headers: { "Accept-Language": "de" } });
  expect(page).toMatchObject({ status: 200, text: "<p>de</p>" });
  expect(await send("/web.min.js?retry=1")).toMatchObject({ status: 200, text: "let page;" });
  for (const target of ["/package.json", "/../web.min.js", "/__proto__", "/constructor"]) {
    // eslint-disable-next-line no-await-in-loop -- One request at a time tells which one fails.
    expect((await send(target)).status, target).toBe(404);
  }
});

it("lets the page run its own script only, and no other page hold or read it", async () => {
  const { headers } = await send("/");
  const policy = String(headers["content-security-policy"]);
  expect(policy).toContain("default-src 'none'");
  expect(policy).toContain("script-src 'self';");
  expect(policy).toContain("frame-ancestors 'none'");
  expect(headers).toMatchObject({
    "cache-control": "no-store",
    "cross-origin-resource-policy": "same-origin",
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff"
  });
  expect(headers).not.toHaveProperty("access-control-allow-origin");
});

it("answers only to its own address, so that no other name can be made to reach it", async () => {
  const { port } = new URL(origin);
  for (const host of [`localhost:${port}`, `evil.example:${port}`, "127.0.0.1"]) {
    // eslint-disable-next-line no-await-in-loop -- One request at a time tells which one fails.
    expect((await send("/", { headers: { Host: host } })).status, host).toBe(403);
  }
});

it("gives a key for the token once", async () => {
  expect(token.length).toBeGreaterThanOrEqual(43);
  expect((await post("/session", json(), { token: "x".repeat(token.length) })).status).toBe(403);
  expect((await post("/session", json(), { token: [token] })).status).toBe(403);
  expect((await post("/session", json(), null)).status).toBe(403);
  const first = await post("/session", json(), { token });
  expect(first.status).toBe(200);
  expect(JSON.parse(first.text).session).not.toBe(token);
  expect((await post("/session", json(), { token })).status).toBe(403);
});

it("gives no key once the token is two minutes old", async () => {
  const now = performance.now();
  vi.spyOn(performance, "now").mockReturnValue(now + 2 * 60_000 + 1);
  expect((await post("/session", json(), { token })).status).toBe(403);
});

it("takes posts only from its own page", async () => {
  const body = JSON.stringify({ token });
  const attempt = (headers: Record<string, string>) =>
    send("/session", { method: "POST", headers, body });
  expect((await attempt({ "Content-Type": "application/json" })).status).toBe(403);
  expect((await attempt({ ...json(), Origin: "https://evil.example" })).status).toBe(403);
  expect((await attempt({ ...json(), Origin: "null" })).status).toBe(403);
  // What a form on any page can send.
  expect((await attempt({ ...json(), "Content-Type": "text/plain" })).status).toBe(415);
  expect((await send("/session", { method: "PUT", headers: json(), body })).status).toBe(403);
  expect((await attempt(json())).status).toBe(200);
});

it("refuses a body that is too large or is no JSON", async () => {
  const body = "x".repeat(5 * 1024 * 1024);
  const large = send("/session", { method: "POST", headers: json(), body });
  // The answer comes while the body is still on its way, which some systems report as an error.
  expect(
    await large.then(
      ({ status }) => status,
      () => 413
    )
  ).toBe(413);
  expect((await send("/session", { method: "POST", headers: json(), body: "{" })).status).toBe(400);
});

it("carries messages both ways for a page that has a key", async () => {
  expect((await post("/events", json(), null)).status).toBe(403);
  const headers = await openSession();
  expect((await post("/messages", headers, [])).status).toBe(400);
  const page = await openPage(headers);
  expect(onPages).toHaveBeenLastCalledWith(1);

  const received: unknown[] = [];
  channels[0]!.onDidReceiveMessage((message) => received.push(message));
  expect((await post("/messages", json(), ["no key"])).status).toBe(403);
  expect((await post("/messages", { ...headers, "X-Branchwise-Session": "x" }, [1])).status).toBe(
    403
  );
  expect((await post("/messages", headers, "no list")).status).toBe(400);
  expect((await post("/messages", headers, [{ id: 1 }, { id: 2 }])).status).toBe(204);
  expect(received).toEqual([{ id: 1 }, { id: 2 }]);

  await channels[0]!.postMessage({ text: "two\nlines – ✓" });
  await vi.waitFor(() => expect(page.received).toEqual([{ text: "two\nlines – ✓" }]));
  page.close();
});

it("keeps pages apart and stops serving one that closes", async () => {
  const headers = await openSession();
  const one = await openPage(headers);
  expect((await post("/events", headers, null)).status).toBe(409);
  const two = await openPage({ ...headers, "X-Branchwise-Page": "two" });
  expect(onPages).toHaveBeenLastCalledWith(2);

  one.close();
  await vi.waitFor(() => expect(onPages).toHaveBeenLastCalledWith(1));
  expect(disposed).toHaveBeenCalledOnce();
  expect(await channels[0]!.postMessage("late")).toBe(false);
  await channels[1]!.postMessage("still here");
  await vi.waitFor(() => expect(two.received).toEqual(["still here"]));
  two.close();
});
