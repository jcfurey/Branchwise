import {
  EVENTS_PATH,
  MESSAGES_PATH,
  PAGE_HEADER,
  SESSION_HEADER,
  SESSION_PATH
} from "@/shared/window";
import type { PageMessage } from "@/types";
import type { PageHost } from "@/webview/lib/host";
import { shellText } from "@/webview/lib/shell-text";

/** Where the key that `/session` gave out is kept, so that the page can be loaded again. */
const SESSION_KEY = "branchwise.session";
const STATE_KEY = "branchwise.state";

/** What `read` finds under `key` in the tab's storage, which a browser can be told to refuse. */
function stored(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    sessionStorage.setItem(key, value);
  } catch {
    // Full or refused. The page works without, until it is loaded again.
  }
}

/** Post `body` to the program, which answers only its own page. Rejects when it refuses. */
async function post(path: string, headers: Record<string, string>, body: unknown) {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
    cache: "no-store"
  });
  if (!response.ok) {
    throw new Error(`${path}: ${response.status}`);
  }
  return response;
}

/**
 * The key for this tab. The address that opened it carries a token good for one key, which then
 * leaves the address, so that neither the history nor a copied address can open another page.
 */
async function openSession(): Promise<string> {
  const token = location.hash.slice(1);
  if (token === "") {
    const session = stored(SESSION_KEY);
    if (session === null) {
      throw new Error("No session");
    }
    return session;
  }
  history.replaceState(null, "", location.pathname);
  const response = await post(SESSION_PATH, {}, { token });
  const { session } = (await response.json()) as { session: string };
  store(SESSION_KEY, session);
  return session;
}

/** Hand each line of `body`, a message as JSON, to `receive` until the stream ends. */
async function readLines(body: ReadableStream<Uint8Array>, receive: (message: unknown) => void) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- The stream is read in order.
    const { done, value } = await reader.read();
    if (done) {
      return;
    }
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line !== "") {
        receive(JSON.parse(line));
      }
    }
  }
}

/**
 * A page in a browser window of its own, served by the `branchwise` program on this computer. Its
 * messages arrive in one long answer, and the page's own are posted in order, those that gather
 * while a post is under way together. Once the program has gone, every request is answered with
 * that.
 */
export function browserHost(): PageHost {
  /** Names this load of the page, as a reloaded one must not get its predecessor's answers. */
  const page = crypto.randomUUID();
  /** The requests without an answer. */
  const unanswered = new Set<string>();
  let receive: ((message: unknown) => void) | undefined;
  let headers: Record<string, string> | undefined;
  let outgoing: PageMessage[] = [];
  let posting = false;
  let gone = false;

  function refuse(id: string) {
    if (unanswered.delete(id)) {
      const error = { message: shellText("hostGone") };
      receive?.({ kind: "rpc.response", id, success: false, error });
    }
  }

  function end() {
    gone = true;
    outgoing = [];
    for (const id of unanswered) {
      refuse(id);
    }
  }

  async function send() {
    if (posting || headers === undefined) {
      return;
    }
    posting = true;
    try {
      while (outgoing.length > 0) {
        const messages = outgoing;
        outgoing = [];
        // eslint-disable-next-line no-await-in-loop -- A cancel must not overtake its request.
        await post(MESSAGES_PATH, headers, messages);
      }
    } catch {
      end();
    } finally {
      posting = false;
    }
  }

  async function connect() {
    try {
      const keys = { [SESSION_HEADER]: await openSession(), [PAGE_HEADER]: page };
      const response = await post(EVENTS_PATH, keys, null);
      // The program knows the page from here on, and can take its messages.
      headers = keys;
      void send();
      await readLines(response.body!, (message) => {
        const answer = message as { kind?: unknown; id?: unknown };
        if (answer.kind === "rpc.response") {
          unanswered.delete(answer.id as string);
        }
        receive?.(message);
      });
    } catch {
      // Told below, as a stream that simply ends is.
    }
    end();
  }

  return {
    postMessage(message) {
      if (message.kind === "rpc.request") {
        unanswered.add(message.id);
        if (gone) {
          // Later, as any other answer.
          queueMicrotask(() => refuse(message.id));
          return;
        }
      }
      if (!gone) {
        outgoing.push(message);
        void send();
      }
    },
    listen(receiver) {
      receive = receiver;
      void connect();
      // Files of the work tree are not watched. Whoever changed some comes back from elsewhere.
      window.addEventListener("focus", () => {
        if (!gone) {
          receive?.({
            kind: "rpc.notify",
            id: crypto.randomUUID(),
            name: "view.refresh",
            message: null
          });
        }
      });
    },
    getState() {
      try {
        return JSON.parse(stored(STATE_KEY) ?? "null") as unknown;
      } catch {
        return null;
      }
    },
    setState: (state) => store(STATE_KEY, JSON.stringify(state))
  };
}
