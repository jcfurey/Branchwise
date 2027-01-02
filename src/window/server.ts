import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import {
  createServer,
  type IncomingMessage,
  type OutgoingHttpHeaders,
  type ServerResponse
} from "node:http";
import type { AddressInfo } from "node:net";

import type { PageChannel } from "@/backend/rpcServer";
import {
  EVENTS_PATH,
  MESSAGES_PATH,
  PAGE_HEADER,
  SESSION_HEADER,
  SESSION_PATH
} from "@/shared/window";

/** This computer only. A name such as `localhost` could be looked up as something else. */
const ADDRESS = "127.0.0.1";
/** How long the address that opens the page is good for. */
const TOKEN_LIFE_MS = 2 * 60_000;
/** More than any message of the page needs. */
const LARGEST_BODY = 4 * 1024 * 1024;

/**
 * For every answer. The page runs its own script and nothing else, no other page can hold it or
 * read its files, and nothing is kept in a cache or told to another site.
 */
const HEADERS: OutgoingHttpHeaders = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": [
    "default-src 'none'",
    "style-src 'self' 'unsafe-inline'",
    "script-src 'self'",
    "img-src data:",
    "connect-src 'self'",
    // The worker that matches custom issue-link patterns away from the page (custom-links.ts).
    "worker-src blob:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join("; "),
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY"
};

/** A request that gets no more than a number for an answer. */
class Refusal extends Error {
  readonly status: number;
  constructor(status: number) {
    super(String(status));
    this.status = status;
  }
}

/** 256 bits that nobody can guess, in characters an address may hold. */
const secret = () => randomBytes(32).toString("base64url");

/** Whether `given` is `expected`, in a time that does not tell how much of it is right. */
function matches(given: unknown, expected: string) {
  if (typeof given !== "string") {
    return false;
  }
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The JSON that the page posted. */
async function readBody(request: IncomingMessage): Promise<unknown> {
  // Only a page's own script can send this type without the server's leave.
  if (request.headers["content-type"] !== "application/json") {
    throw new Refusal(415);
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > LARGEST_BODY) {
      throw new Refusal(413);
    }
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new Refusal(400);
  }
}

function answer(response: ServerResponse, type: string, body: string | Buffer) {
  response.writeHead(200, { ...HEADERS, "Content-Type": type }).end(body);
}

/** One open page: where its messages go, and the long answer that carries those to it. */
function createChannel(response: ServerResponse) {
  const listeners = new Set<(message: unknown) => unknown>();
  const channel: PageChannel = {
    onDidReceiveMessage(listener) {
      listeners.add(listener);
      return { dispose: () => listeners.delete(listener) };
    },
    // As text, a message never holds a line break of its own.
    postMessage: async (message) => {
      const line = JSON.stringify(message) + "\n";
      if (response.destroyed || response.writableEnded) {
        return false;
      }
      response.write(line);
      return true;
    }
  };
  return {
    channel,
    deliver(message: unknown) {
      for (const listener of listeners) {
        listener(message);
      }
    }
  };
}

export type WindowServer = {
  /** The address that opens the page, once and soon. */
  url: string;
  close(): void;
};

/**
 * Serve the page to one browser on this computer. Whoever has the address `url` can open the page
 * once within two minutes; the page then holds a key that every other request needs. A page of
 * another site can neither guess the key nor send it: it would need this server's leave for the
 * header, which nobody gets. A name made to point here is refused by its `Host`.
 */
export async function startWindowServer({
  files,
  shell,
  connect,
  onPages
}: {
  /** The path on disk of each file the page loads, and its type, by the name it asks for. */
  files: Readonly<Record<string, { path: string; type: string }>>;
  /** The page's HTML, given the languages the browser asks for. */
  shell(languages: string): string;
  /** Serve the page on `channel` until the result is disposed. */
  connect(channel: PageChannel): { dispose(): void };
  /** Called whenever a page opens or closes, with how many are open. */
  onPages(open: number): void;
}): Promise<WindowServer> {
  let token: string | undefined = secret();
  const tokenEnds = performance.now() + TOKEN_LIFE_MS;
  const sessions = new Set<string>();
  const pages = new Map<string, ReturnType<typeof createChannel>>();
  let origin = "";

  /** The page that sent `request`, by the name it gave itself, if it has a key. */
  function pageOf(request: IncomingMessage) {
    const key = request.headers[SESSION_HEADER.toLowerCase()];
    const page = request.headers[PAGE_HEADER.toLowerCase()];
    if (![...sessions].some((session) => matches(key, session)) || typeof page !== "string") {
      throw new Refusal(403);
    }
    return page;
  }

  async function openSession(request: IncomingMessage, response: ServerResponse) {
    const body = (await readBody(request)) as { token?: unknown } | null;
    if (token === undefined || performance.now() > tokenEnds || !matches(body?.token, token)) {
      throw new Refusal(403);
    }
    token = undefined;
    const session = secret();
    sessions.add(session);
    answer(response, "application/json", JSON.stringify({ session }));
  }

  function openPage(name: string, response: ServerResponse) {
    if (pages.has(name)) {
      throw new Refusal(409);
    }
    response.writeHead(200, { ...HEADERS, "Content-Type": "application/x-ndjson" });
    // An empty line, so that the page hears at once that its messages have somewhere to go.
    response.write("\n");
    const page = createChannel(response);
    pages.set(name, page);
    const served = connect(page.channel);
    response.on("close", () => {
      pages.delete(name);
      served.dispose();
      onPages(pages.size);
    });
    onPages(pages.size);
  }

  async function takeMessages(request: IncomingMessage, response: ServerResponse) {
    const page = pages.get(pageOf(request));
    const messages = await readBody(request);
    if (page === undefined || !Array.isArray(messages)) {
      throw new Refusal(400);
    }
    response.writeHead(204, HEADERS).end();
    for (const message of messages) {
      page.deliver(message);
    }
  }

  async function handle(request: IncomingMessage, response: ServerResponse) {
    if (`http://${request.headers.host}` !== origin) {
      throw new Refusal(403);
    }
    const url = request.url ?? "";
    if (request.method === "GET") {
      if (url === "/") {
        answer(
          response,
          "text/html; charset=utf-8",
          shell(request.headers["accept-language"] ?? "")
        );
        return;
      }
      // Loaded again under another query when it came empty; see reload-bundle.ts.
      const name = url.slice(1).split("?")[0]!;
      const file = Object.hasOwn(files, name) ? files[name] : undefined;
      if (file === undefined) {
        throw new Refusal(404);
      }
      answer(response, file.type, await readFile(file.path));
      return;
    }
    // Browsers name where a post comes from, and scripts cannot change that.
    if (request.method !== "POST" || request.headers.origin !== origin) {
      throw new Refusal(403);
    }
    switch (url) {
      case SESSION_PATH:
        await openSession(request, response);
        return;
      case EVENTS_PATH:
        openPage(pageOf(request), response);
        return;
      case MESSAGES_PATH:
        await takeMessages(request, response);
        return;
      default:
        throw new Refusal(404);
    }
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error: unknown) => {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      const status = error instanceof Refusal ? error.status : 500;
      // What is left of a refused body is not waited for.
      response.writeHead(status, { ...HEADERS, Connection: "close" }).end();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, ADDRESS, resolve);
  });
  origin = `http://${ADDRESS}:${(server.address() as AddressInfo).port}`;

  return {
    // After the `#`, which a browser keeps to itself: it is in no request and no log.
    url: `${origin}/#${token}`,
    close() {
      server.close();
      server.closeAllConnections();
    }
  };
}
