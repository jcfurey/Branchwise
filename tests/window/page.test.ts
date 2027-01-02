import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createRepoManager } from "@/backend/repoManager";
import type { PageChannel } from "@/backend/rpcServer";
import type { RepositoryAction } from "@/backend/types";
import type { RpcMethod } from "@/types";
import { serveWindowPage, windowHtml, type WindowRequest } from "@/window/page";
import { copyText, openAddress } from "@/window/programs";
import { createSavedState } from "@/window/saved-state";
import type { Zed } from "@/window/zed";

import { run, sandbox } from "@tests/backend/sandbox";

vi.mock("@/window/programs", () => ({
  copyText: vi.fn(async () => true),
  openAddress: vi.fn(async () => {})
}));

type Message = {
  kind: string;
  id: string;
  name?: string;
  message?: unknown;
  success?: boolean;
  result?: unknown;
  error?: { message: string };
};

const box = sandbox();
const zed = {
  openCommitDiff: vi.fn<Zed["openCommitDiff"]>(async () => {}),
  openEffect: vi.fn<Zed["openEffect"]>(async () => {})
};
let repo: string;
let request: WindowRequest;
let sent: Message[];
let listener: (message: unknown) => unknown;
let page: { dispose(): void };

beforeEach(() => {
  repo = box.repo();
  sent = [];
  request = { folder: repo, commit: null };
  const channel: PageChannel = {
    onDidReceiveMessage(receive) {
      listener = receive;
      return { dispose() {} };
    },
    postMessage: async (message) => {
      sent.push(message as Message);
      return true;
    }
  };
  page = serveWindowPage(channel, {
    request,
    gitPath: "git",
    language: "en-GB",
    repoManager: createRepoManager(createSavedState(box.folder())),
    zed,
    log: { debug() {}, warn() {}, error() {} }
  });
});
afterEach(() => page.dispose());

let count = 0;
async function call(method: RpcMethod, params: unknown): Promise<Message> {
  const id = `call-${++count}`;
  listener({ kind: "rpc.request", id, method, params });
  return await vi.waitFor(() => {
    const answer = sent.find((message) => message.kind === "rpc.response" && message.id === id);
    expect(answer).toBeDefined();
    return answer!;
  }, 10_000);
}
const act = (action: unknown) => call("git.action", { repo, action });
const notes = () => sent.filter(({ kind }) => kind === "rpc.notify");

it("tells the page that it only shows, and in which language", async () => {
  const { result } = await call("webview.initialize", null);
  expect(result).toMatchObject({
    features: { actions: false, editorViews: false },
    config: { locale: "en-GB", dragAndDrop: false }
  });
  expect(windowHtml("fr")).toMatch(/<html [^>]*lang="fr"/);
});

it("lists the repositories under its folder and reads them", async () => {
  expect((await call("repo.scan", null)).result).toEqual({
    repos: [{ name: path.basename(repo), path: repo }]
  });
  const commits = await call("git.commits", {
    repo,
    branch: "",
    maxCommits: 10,
    showRemoteBranch: true,
    currentHash: null,
    hard: true
  });
  expect(commits).toMatchObject({ success: true, result: { commits: [{ message: "init" }] } });
});

it("refuses every action that changes the repository, and does none of it", async () => {
  const head = run(repo, "rev-parse", "HEAD");
  const state = () => run(repo, "for-each-ref") + run(repo, "status", "--porcelain=v2", "--branch");
  const before = state();
  const stash = { ref: "stash@{0}", hash: head, message: "" };
  const actions: unknown[] = [
    { kind: "createBranch", branchName: "new", commitHash: head },
    { kind: "checkoutCommit", commitHash: head },
    { kind: "addTag", tagName: "new", commitHash: head, lightweight: true, message: "" },
    { kind: "saveStash", message: "", includeUntracked: true },
    { kind: "stash", operation: "drop", stash, reinstateIndex: false },
    { kind: "conflict", path: "f", operation: "stage" },
    { kind: "undoSafetyNet", id: "1" },
    { kind: "viewEverything" },
    {}
  ];
  for (const action of actions) {
    // eslint-disable-next-line no-await-in-loop -- One at a time tells which one is let through.
    const answer = await act(action);
    expect(answer, JSON.stringify(action)).toMatchObject({
      success: false,
      error: { message: expect.stringContaining("only shows the repository") }
    });
  }
  for (const method of ["git.init", "git.clone", "folder.open", "settings.open"] as const) {
    // eslint-disable-next-line no-await-in-loop -- As above.
    expect((await call(method, null)).result, method).toBe(false);
  }
  expect(state()).toBe(before);
  expect(zed.openEffect).not.toHaveBeenCalled();
});

it("opens in Zed what only looks", async () => {
  const hash = run(repo, "rev-parse", "HEAD");
  const look: RepositoryAction = { kind: "viewCommitChanges", hash };
  expect((await act(look)).success).toBe(true);
  expect(zed.openEffect).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ folder: repo }),
    expect.objectContaining({ kind: "changes" })
  );
  const diff = { repo, commitHash: hash, oldFilePath: "f", newFilePath: "f", type: "A" };
  expect((await call("diff.open", diff)).success).toBe(true);
  expect(zed.openCommitDiff).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ folder: repo }),
    diff
  );
});

it("says what went wrong when Zed cannot open something", async () => {
  zed.openEffect.mockRejectedValueOnce(new Error("no Zed"));
  const answer = await act({ kind: "viewCommitChanges", hash: run(repo, "rev-parse", "HEAD") });
  expect(answer).toMatchObject({ success: false, error: { message: "no Zed" } });
});

it("shows the commit it was asked for, once", async () => {
  const hash = run(repo, "rev-parse", "HEAD");
  request.commit = { repo, hash };
  await call("page.ready", null);
  expect(notes()).toMatchObject([
    { name: "repo.select", message: { path: repo } },
    { name: "view.reveal", message: { repo, hash, details: true } }
  ]);
  await call("page.ready", null);
  expect(notes()).toHaveLength(2);
});

it("opens only web addresses", async () => {
  for (const url of ["file:///etc/passwd", "javascript:alert(1)", "https://", "-a Calculator", 1]) {
    // eslint-disable-next-line no-await-in-loop -- One at a time tells which one is let through.
    expect((await call("url.open", url)).success, String(url)).toBe(false);
  }
  expect(openAddress).not.toHaveBeenCalled();
  await call("url.open", "https://example.com/a?b#c");
  expect(openAddress).toHaveBeenCalledExactlyOnceWith("https://example.com/a?b#c");
  expect((await call("clipboard.copy", "text")).result).toBe(true);
  expect((await call("clipboard.copy", { text: "no" })).result).toBe(false);
  expect(copyText).toHaveBeenCalledExactlyOnceWith("text");
});

it("tells the page when the repository on show changes", async () => {
  await call("git.commits", {
    repo,
    branch: "",
    maxCommits: 10,
    showRemoteBranch: true,
    currentHash: null,
    hard: true
  });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  run(repo, "branch", "made-elsewhere");
  await vi.waitFor(
    () => expect(notes()).toContainEqual(expect.objectContaining({ name: "repo.updated" })),
    10_000
  );
});
