// @vitest-environment jsdom
// What a refresh draws and asks for. A row calls `getCommitDate` once per render, so counting
// those calls counts the rows drawn.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { RepositoryQuery, RepositoryQueryData, RepositoryState } from "@/backend/types";
import type { WebviewConfig } from "@/types";
import { App } from "@/webview/App";
import { refresh } from "@/webview/lib/actions";
import { resetRepositoryState } from "@/webview/lib/repository-actions";
import { commitHead, commitList } from "@/webview/lib/stores";
import { fetchWorkspace } from "@/webview/lib/workspace-actions";
import { getCommitDate } from "@/webview/utils/date";

import { attachHost, reconfigure } from "@tests/webview/components/commit/commit-view-fixtures";
import {
  chain,
  reply,
  resetGraphView,
  sentQueries
} from "@tests/webview/components/commit/graph-view-harness";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

vi.mock("@/webview/utils/date", async (original) => {
  const actual = await original<typeof import("@/webview/utils/date")>();
  return { ...actual, getCommitDate: vi.fn(actual.getCommitDate) };
});

const drawn = vi.mocked(getCommitDate);
let worktrees: RepositoryState["worktrees"];
let host: HTMLDivElement;
let restore = () => {};

/** What the extension answers about a repository that never changes, as a new object each time. */
function answerOf(query: RepositoryQuery): RepositoryQueryData | null {
  switch (query.kind) {
    case "state":
      return {
        kind: "state",
        state: {
          remotes: [],
          pushDefault: null,
          branches: [],
          remoteBranches: [],
          tags: [],
          worktrees: structuredClone(worktrees),
          head: "main",
          operation: null,
          conflicts: [],
          staged: 0
        }
      };
    case "conflictForecast":
      return { kind: "conflictForecast", conflicts: [] };
    case "pushStatus":
      return { kind: "pushStatus", unpushed: ["c"], unpulled: [] };
    case "stashes":
      return { kind: "stashes", stashes: [] };
    case "worktreeChanges":
      return { kind: "worktreeChanges", worktrees: [{ path: "/work/other", state: "clean" }] };
    default:
      return null;
  }
}

/** Answer every query posted so far, and those the answers lead to; say which were asked. */
function answerAll() {
  const kinds: string[] = [];
  for (let round = 0; round < 5; round++) {
    const sent = vscodeApi.postMessage.mock.calls.map(([message]) => message);
    vscodeApi.postMessage.mockClear();
    for (const message of sent) {
      if (message.command === "repositoryQuery") {
        kinds.push(message.query.kind);
        const data = answerOf(message.query);
        if (data !== null) {
          reply(message, { data });
        }
      }
    }
  }
  return kinds;
}

/** Show the page with `settings`, and have everything it asks for answered. */
function open(settings: Partial<WebviewConfig>) {
  restore = reconfigure(settings);
  act(() => render(h(App, { repos: [{ name: "repo", path: "/work/repo" }] }), host));
  answerAll();
  act(() => refresh());
  answerAll();
  expect(host.querySelectorAll("tr[data-commit-hash]")).toHaveLength(3);
  drawn.mockClear();
}

beforeAll(() => setupWebviewTest({ dispatchMessages: true }));
beforeEach(() => {
  resetGraphView();
  resetRepositoryState();
  worktrees = [];
  commitList.value = chain("c", "b", "a");
  commitHead.value = "c";
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  host = attachHost();
});
afterEach(() => {
  act(() => render(null, host));
  host.remove();
  restore();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("draws no row for a refresh whose conflict forecast and push status are the same", () => {
  open({ conflictForecast: "localAndRemote", showWorktrees: false });
  act(() => refresh());
  expect(answerAll()).toEqual(expect.arrayContaining(["conflictForecast", "pushStatus"]));
  expect(drawn).not.toHaveBeenCalled();
});

it("draws no row for a refresh that found the other worktrees as they were", () => {
  const worktree = { bare: false, locked: false, prunable: false };
  worktrees = [
    { ...worktree, path: "/work/repo", head: "c", branch: "main" },
    { ...worktree, path: "/work/other", head: "a", branch: "topic" }
  ];
  open({ conflictForecast: "off", showWorktrees: true });
  act(() => refresh());
  expect(answerAll()).toContain("worktreeChanges");
  expect(drawn).not.toHaveBeenCalled();
});

it("asks for the conflict forecast once, for the graph and the Branches pane together", () => {
  open({ conflictForecast: "localAndRemote" });
  act(() => refresh());
  expect(sentQueries("conflictForecast")).toHaveLength(1);
});

it("reads nothing about the repository shown again while others are fetched", async () => {
  open({ conflictForecast: "localAndRemote" });
  const others = ["/work/one", "/work/two", "/work/three"];
  act(() => void fetchWorkspace(others));
  const askedAbout: string[] = [];
  for (let round = 0; round < 8; round++) {
    const sent = vscodeApi.postMessage.mock.calls.map(([message]) => message);
    vscodeApi.postMessage.mockClear();
    askedAbout.push(...sent.map((message) => message.repo));
    act(() => {
      for (const { command, repo, requestId } of sent) {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: { command, repo, requestId, status: null, data: null }
          })
        );
      }
    });
    // Each repository's steps wait for the answer to the one before.
    // eslint-disable-next-line no-await-in-loop
    await act(async () => {});
  }
  expect([...new Set(askedAbout)]).toStrictEqual(others);
  expect(drawn).not.toHaveBeenCalled();
});
