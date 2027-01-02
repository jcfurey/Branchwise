import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { extConfig, resolveBuiltInGitPath } from "@/extension/config";
import { DiffDocProvider } from "@/extension/diff-doc-provider";
import { DiffFileProvider } from "@/extension/diff-file-provider";
import { createGraphPages } from "@/extension/graph-page";
import { initRpcNotify } from "@/extension/rpc/rpc-notify";
import { setGraphVisible } from "@/extension/watchers/git-repo.watcher";
import type { RpcMethod, RpcMethodMap } from "@/types";

type Listener<T> = (event: T) => void;

const fake = vi.hoisted(() => ({
  gitPath: undefined as unknown,
  /** VS Code's own Git extension, where it has one. */
  gitExtension: undefined as { isActive: boolean; activate: () => Promise<unknown> } | undefined,
  /** Every `dispose` the code under test makes on the fakes, in order. */
  disposed: [] as string[],
  registrations: [] as { scheme: string; provider: unknown }[],
  fileRegistrations: [] as { scheme: string; provider: unknown; options: unknown }[],
  createGit: vi.fn()
}));

const tracked = (name: string) => ({ dispose: () => fake.disposed.push(name) });

vi.mock("vscode", () => ({
  extensions: { getExtension: () => fake.gitExtension },
  workspace: {
    getConfiguration: (section: string) => ({
      get: (key: string, fallback?: unknown) =>
        section === "git" && key === "path" ? fake.gitPath : fallback
    }),
    registerTextDocumentContentProvider: (scheme: string, provider: unknown) => {
      fake.registrations.push({ scheme, provider });
      return tracked("registration");
    },
    registerFileSystemProvider: (scheme: string, provider: unknown, options: unknown) => {
      fake.fileRegistrations.push({ scheme, provider, options });
      return tracked("file registration");
    },
    onDidCloseTextDocument: () => tracked("closed-document listener")
  },
  EventEmitter: class {
    event = () => tracked("change listener");
    dispose() {
      fake.disposed.push("change emitter");
    }
  }
}));

vi.mock("@/extension/watchers/git-repo.watcher");
vi.mock(import("@/backend/utils/runGit"), async (importOriginal) => ({
  ...(await importOriginal()),
  readBytesWithInput: () => Promise.reject(new Error("no batch")),
  readGitBytes: async () => Buffer.from("content")
}));
vi.mock("@/backend/gitClient", () => ({
  createGit: fake.createGit.mockImplementation(() => ({
    showBuffer: async () => Buffer.from("content")
  }))
}));

let storage: string;

beforeEach(() => {
  storage = mkdtempSync(join(tmpdir(), "branchwise graph page "));
  fake.gitPath = undefined;
  fake.gitExtension = undefined;
  fake.disposed.length = 0;
  fake.registrations.length = 0;
  fake.fileRegistrations.length = 0;
});

afterEach(() => rmSync(storage, { recursive: true, force: true }));

function memento(values: Record<string, unknown> = {}) {
  return {
    get: (key: string, fallback?: unknown) => (key in values ? values[key] : fallback),
    update: vi.fn(async () => {})
  };
}

function extensionContext(savedRepos: Record<string, unknown> = {}) {
  return {
    subscriptions: [] as { dispose(): void }[],
    globalStoragePath: storage,
    globalState: memento(),
    workspaceState: memento({ repoStates: savedRepos })
  };
}

function start(savedRepos?: Record<string, unknown>) {
  const ctx = extensionContext(savedRepos);
  const pages = createGraphPages(ctx as unknown as import("vscode").ExtensionContext);
  return { ctx, pages };
}

/** A panel whose visibility a test flips, with a page that records what it is sent. */
function panelShowing(visible: boolean) {
  let viewStateListener: Listener<unknown> | undefined;
  let pageListener: Listener<unknown> | undefined;
  const panel = {
    visible,
    webview: {
      onDidReceiveMessage: vi.fn((listener: Listener<unknown>) => {
        pageListener = listener;
        return tracked("page listener");
      }),
      postMessage: vi.fn(async (_message: unknown) => true)
    },
    onDidChangeViewState: vi.fn((listener: Listener<unknown>) => {
      viewStateListener = listener;
      return tracked("view-state listener");
    })
  };
  return {
    panel: panel as unknown as import("vscode").WebviewPanel,
    page: panel.webview,
    /** VS Code reports a view-state change; `nowVisible` is the panel's visibility afterwards. */
    viewStateChanges(nowVisible: boolean) {
      panel.visible = nowVisible;
      viewStateListener?.({ webviewPanel: panel });
    },
    /** The page sends a request; the result settles once it has been answered. */
    request<M extends RpcMethod>(method: M, params: RpcMethodMap[M]["params"]) {
      return pageListener?.({ kind: "rpc.request", id: method, method, params });
    }
  };
}

/** Attach the panel as the view command does, which sends it the notifications as well. */
function open(
  pages: ReturnType<typeof createGraphPages>,
  view: ReturnType<typeof panelShowing>,
  onReady = () => {}
) {
  const attachment = pages.attach(view.panel, onReady);
  initRpcNotify(view.panel.webview);
  return attachment;
}

const refresh = expect.objectContaining({
  kind: "rpc.notify",
  name: "view.refresh",
  message: null
});
const answerTo = (method: RpcMethod, result: unknown) => ({
  kind: "rpc.response",
  id: method,
  success: true,
  result
});

function documentUri(repo: string, id: string) {
  return {
    path: "/f.txt",
    query: `commit=${"ab".repeat(20)}&repo=${encodeURIComponent(repo)}`,
    toString: () => `branchwise:${id}`
  } as unknown as import("vscode").Uri;
}

describe("creating the graph pages", () => {
  test("registers one provider for branchwise documents and keeps its registration", () => {
    const { ctx } = start();
    expect(fake.registrations).toHaveLength(1);
    expect(fake.registrations[0]!.scheme).toBe("branchwise");
    expect(fake.registrations[0]!.provider).toBeInstanceOf(DiffDocProvider);
    expect(ctx.subscriptions).toHaveLength(1);
    expect(fake.createGit).not.toHaveBeenCalled();
  });

  test("registers one provider for the files of previews, which cannot be written", () => {
    start();
    expect(fake.fileRegistrations).toEqual([
      {
        scheme: "branchwise-file",
        provider: expect.any(DiffFileProvider),
        options: { isCaseSensitive: true, isReadonly: true }
      }
    ]);
  });

  // Decision legacy Q1: deactivation disposes the provider as well as its registration.
  test("disposes the provider itself along with its registration at deactivation", () => {
    const { ctx } = start();
    expect(fake.disposed).toEqual([]);
    for (const subscription of ctx.subscriptions) {
      subscription.dispose();
    }
    expect(fake.disposed.toSorted()).toEqual(
      ["change emitter", "closed-document listener", "file registration", "registration"].toSorted()
    );
  });

  test("serves saved repositories through a Git client for the current Git path", async () => {
    start({ "/repo/a": { columnWidths: null } });
    const provider = fake.registrations[0]!.provider as DiffDocProvider;

    expect(await provider.provideTextDocumentContent(documentUri("/repo/a", "1"))).toBe("content");
    expect(fake.createGit).toHaveBeenCalledExactlyOnceWith("/repo/a", extConfig.gitPath());

    // Unsaved and not opened this session: no Git at all.
    expect(await provider.provideTextDocumentContent(documentUri("/repo/b", "2"))).toBe("");
    expect(fake.createGit).toHaveBeenCalledOnce();

    fake.gitPath = "/opt/other/git";
    await provider.provideTextDocumentContent(documentUri("/repo/a", "3"));
    expect(fake.createGit).toHaveBeenLastCalledWith("/repo/a", "/opt/other/git");
  });
});

describe("a diff restored with the window", () => {
  test("is read by the Git that VS Code found, once it has", async () => {
    // Restoring it starts the extension while VS Code still looks for Git, which may be in no
    // folder of the PATH, as on Windows. An empty document would stay until its tab is closed.
    const { promise, resolve } = Promise.withResolvers<unknown>();
    fake.gitExtension = { isActive: false, activate: () => promise };
    const lookup = resolveBuiltInGitPath();
    start({ "/repo/a": { columnWidths: null } });
    const documents = fake.registrations[0]!.provider as DiffDocProvider;
    const files = fake.fileRegistrations[0]!.provider as DiffFileProvider;
    const text = documents.provideTextDocumentContent(documentUri("/repo/a", "restored"));
    const bytes = files.readFile(documentUri("/repo/a", "restored picture"));
    await new Promise((settled) => setTimeout(settled, 20));

    resolve({ getAPI: () => ({ git: { path: "/program files/git" } }) });
    try {
      expect(await text).toBe("content");
      expect(Buffer.from(await bytes).toString()).toBe("content");
      expect(fake.createGit.mock.calls).toEqual([
        ["/repo/a", "/program files/git"],
        ["/repo/a", "/program files/git"]
      ]);
    } finally {
      await lookup;
      fake.gitExtension = undefined;
      await resolveBuiltInGitPath();
    }
  });
});

describe("attaching a panel", () => {
  test("serves every page with the shared repository state and the current settings", async () => {
    const { pages } = start();
    const first = panelShowing(true);
    const second = panelShowing(true);
    pages.attach(first.panel, () => {});
    pages.attach(second.panel, () => {});

    await first.request("repo.save", { repo: "/repo/a", state: { hiddenRemotes: ["up"] } });
    await second.request("repo.open", { repo: "/repo/a" });
    expect(second.page.postMessage).toHaveBeenCalledExactlyOnceWith(
      answerTo("repo.open", { columnWidths: null, hiddenRemotes: ["up"] })
    );

    fake.gitPath = "/opt/other/git";
    void second.request("git.remotes", { repo: "/repo/a", branchName: null });
    expect(fake.createGit).toHaveBeenCalledExactlyOnceWith(
      "/repo/a",
      "/opt/other/git",
      expect.any(AbortSignal)
    );
  });

  test("listens to the page and the view state at once, and posts nothing yet", () => {
    const { pages } = start();
    const { panel, page } = panelShowing(true);
    pages.attach(panel, () => {});
    expect(page.onDidReceiveMessage).toHaveBeenCalledOnce();
    expect(panel.onDidChangeViewState).toHaveBeenCalledOnce();
    expect(page.postMessage).not.toHaveBeenCalled();
  });

  test("says each time that the page listens", async () => {
    const { pages } = start();
    const view = panelShowing(true);
    const onReady = vi.fn();
    pages.attach(view.panel, onReady);
    expect(onReady).not.toHaveBeenCalled();
    await view.request("page.ready", null);
    expect(onReady).toHaveBeenCalledOnce();
    expect(view.page.postMessage).toHaveBeenCalledExactlyOnceWith(answerTo("page.ready", null));
    await view.request("page.ready", null);
    expect(onReady).toHaveBeenCalledTimes(2);
  });

  test("refreshes the page only when a hidden panel becomes visible", () => {
    const { pages } = start();
    const view = panelShowing(true);
    open(pages, view);

    for (const visible of [true, false, false]) {
      view.viewStateChanges(visible);
    }
    expect(view.page.postMessage).not.toHaveBeenCalled();

    view.viewStateChanges(true);
    expect(view.page.postMessage).toHaveBeenCalledExactlyOnceWith(refresh);

    view.viewStateChanges(true);
    expect(view.page.postMessage).toHaveBeenCalledOnce();
  });

  test("tells the watcher whether the panel can be seen, from the moment it is attached", () => {
    const { pages } = start();
    const view = panelShowing(false);
    const attached = open(pages, view);
    const told = vi.mocked(setGraphVisible).mock.calls;
    expect(told).toEqual([[false]]);

    view.viewStateChanges(true);
    view.viewStateChanges(true);
    view.viewStateChanges(false);
    expect(told).toEqual([[false], [true], [false]]);

    // The next panel starts from what it shows itself.
    attached.dispose();
    open(pages, panelShowing(true));
    expect(told.at(-1)).toEqual([true]);
  });

  test("refreshes a panel attached while hidden when it first shows", () => {
    const { pages } = start();
    const view = panelShowing(false);
    open(pages, view);
    view.viewStateChanges(true);
    expect(view.page.postMessage).toHaveBeenCalledExactlyOnceWith(refresh);
  });

  test("survives a refresh the page can no longer receive", async () => {
    const { pages } = start();
    const view = panelShowing(false);
    view.page.postMessage.mockRejectedValueOnce(new Error("Webview is disposed"));
    open(pages, view);
    view.viewStateChanges(true);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.page.postMessage).toHaveBeenCalledOnce();
  });

  test("lets go of the page and the view state once, however often disposed", () => {
    const { pages } = start();
    const attachment = open(pages, panelShowing(true));
    attachment.dispose();
    attachment.dispose();
    expect(fake.disposed.toSorted()).toEqual(["page listener", "view-state listener"]);
  });

  test("lets go of an open panel at deactivation, which stops the reads it started", () => {
    // A window that closes or reloads disposes the subscriptions, not the panel. A search still
    // running then would go on by itself, with nobody left to read what it finds.
    const { ctx, pages } = start();
    const view = panelShowing(true);
    pages.attach(panelShowing(true).panel, () => {}).dispose();
    const attached = pages.attach(view.panel, () => {});
    // A read that goes on until something stops it.
    const getRemotes = () => new Promise(() => {});
    fake.createGit.mockReturnValueOnce({ getRemotes });
    void view.request("git.remotes", { repo: "/repo/a", branchName: null });
    const signal = fake.createGit.mock.lastCall![2] as AbortSignal;
    expect(signal.aborted).toBe(false);
    fake.disposed.length = 0;

    for (const subscription of ctx.subscriptions) {
      subscription.dispose();
    }
    expect(signal.aborted).toBe(true);
    const released = [
      "change emitter",
      "closed-document listener",
      "file registration",
      "page listener",
      "registration",
      "view-state listener"
    ];
    expect(fake.disposed.toSorted()).toEqual(released);

    attached.dispose();
    expect(fake.disposed.toSorted()).toEqual(released);
  });
});
