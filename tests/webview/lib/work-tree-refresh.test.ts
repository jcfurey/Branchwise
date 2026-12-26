// @vitest-environment jsdom
// What the page reads again when the extension says that only files in the work tree changed.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryQuery, RepositoryQueryData, RepositoryState } from "@/backend/types";
import type { RequestMessage } from "@/types";
import { refresh, selectRepo } from "@/webview/lib/actions";
import { commitStatsFailed, requestCommitStats } from "@/webview/lib/commit-stats";
import { useContainingRefs } from "@/webview/lib/containing-refs";
import { resetGraphRequests } from "@/webview/lib/graph-requests";
import { handleLoadBranches } from "@/webview/lib/handler/load-branches";
import { handleLoadCommits } from "@/webview/lib/handler/load-commits";
import {
  handleRepositoryQuery,
  repositoryState,
  requestRepositoryState,
  resetRepositoryState
} from "@/webview/lib/repository-actions";
import { initRpcHandler } from "@/webview/lib/rpc/rpc-handler";
import * as stores from "@/webview/lib/stores";
import { useRepositoryQuery, useSettledRepositoryQuery } from "@/webview/lib/use-repository-query";

import { vscodeApi } from "@tests/webview/setup";
import { latestGraphRequest, setupWebviewTest } from "@tests/webview/test-utils";

const REPO = "/work/app";
const HEAD = "a".repeat(40);

const loaded: RepositoryState = {
  head: "main",
  branches: [
    {
      name: "main",
      hash: HEAD,
      upstream: "",
      ahead: 0,
      behind: 0,
      gone: false,
      date: 1,
      merged: true
    }
  ],
  remoteBranches: [],
  remotes: [],
  pushDefault: null,
  tags: [],
  worktrees: [
    { path: REPO, head: HEAD, branch: "main", bare: false, locked: false, prunable: false }
  ],
  operation: null,
  conflicts: [],
  staged: 0,
  undo: null
};

type Read = Extract<RequestMessage, { command: "repositoryQuery" }>;
const posted = () => vscodeApi.postMessage.mock.calls.map(([message]) => message as RequestMessage);
const reads = (kind?: RepositoryQuery["kind"]) =>
  posted().filter(
    (message): message is Read =>
      message.command === "repositoryQuery" && (kind === undefined || message.query.kind === kind)
  );
/** Everything asked for since the record was cleared: a command, or the kind of a query. */
const asked = () =>
  posted().map((message) =>
    message.command === "repositoryQuery" ? message.query.kind : message.command
  );

function reply(read: Read, data: RepositoryQueryData | null, status: string | null = null) {
  act(() => handleRepositoryQuery({ repo: read.repo, requestId: read.requestId!, data, status }));
}
const replyState = (state: RepositoryState) =>
  reply(reads("state").at(-1)!, { kind: "state", state: structuredClone(state) });

function replyRows() {
  act(() =>
    handleLoadCommits({
      ...latestGraphRequest("loadCommits"),
      commits: [],
      head: HEAD,
      moreCommitsAvailable: false,
      uncommittedChanges: 1
    } as Parameters<typeof handleLoadCommits>[0])
  );
}

function notify(message: Record<string, unknown>) {
  act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        data: { kind: "rpc.notify", id: "note", name: "repo.updated", message }
      })
    );
  });
}
/** The extension's word that files in the work tree changed, and nothing else. */
const filesChanged = () => notify({ path: REPO, workTree: true });

let container: HTMLDivElement;

function show(...queries: RepositoryQuery[]) {
  function Asks({ query }: { query: RepositoryQuery }) {
    useRepositoryQuery(query);
    return null;
  }
  act(() =>
    render(h("div", {}, ...queries.map((query) => h(Asks, { key: query.kind, query }))), container)
  );
}

beforeAll(() => {
  setupWebviewTest();
  initRpcHandler(new Map());
});
beforeEach(() => {
  resetGraphRequests();
  resetRepositoryState();
  stores.selectedRepo.value = REPO;
  stores.selectedBranch.value = "*";
  stores.commitList.value = [];
  stores.graphErrors.value = {};
  stores.repoStates.value = {};
  requestRepositoryState();
  replyState(loaded);
  container = document.createElement("div");
  document.body.append(container);
  vscodeApi.postMessage.mockClear();
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

const HISTORY_QUERIES: RepositoryQuery[] = [
  { kind: "stashes" },
  { kind: "bisect" },
  { kind: "pushStatus" },
  { kind: "conflictForecast", scope: "local" },
  { kind: "branchFocus", branch: "main", hashes: [HEAD] },
  { kind: "appliedCommits", branch: "topic" }
];

describe("a change to files in the work tree only", () => {
  it("reads the rows and the state again, and not the branches", () => {
    filesChanged();
    expect(asked()).toStrictEqual(["state", "loadCommits"]);
  });

  it("leaves what refs and history decide as it was read", () => {
    show(...HISTORY_QUERIES);
    expect(reads()).toHaveLength(HISTORY_QUERIES.length);
    vscodeApi.postMessage.mockClear();

    filesChanged();
    // The reads still under way go on.
    expect(asked()).toStrictEqual(["state", "loadCommits"]);

    act(() => refresh());
    expect(asked()).toEqual(expect.arrayContaining(HISTORY_QUERIES.map((query) => query.kind)));
  });

  it("reads every other query again", () => {
    show(
      { kind: "workingTree" },
      { kind: "fastForwardPlan" },
      { kind: "submodulePlan", path: "lib", staged: false }
    );
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(asked().toSorted()).toStrictEqual(
      [
        "state",
        "loadCommits",
        "workingTree",
        "fastForwardPlan",
        "submodulePlan",
        // Each read still waiting for its answer is given up first.
        "cancelRepositoryQuery",
        "cancelRepositoryQuery",
        "cancelRepositoryQuery"
      ].toSorted()
    );
  });

  it("reads the workspace's repositories again", () => {
    function Listing() {
      useSettledRepositoryQuery<"workspace">({ kind: "workspace" });
      return null;
    }
    act(() => render(h(Listing, {}), container));
    reply(reads("workspace")[0]!, { kind: "workspace", entries: [] });
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(reads("workspace")).toHaveLength(1);
  });

  it("is taken as any change when the message does not say so with `true`", () => {
    notify({ path: REPO });
    notify({ path: REPO, workTree: "yes" });
    expect(asked().filter((name) => name === "loadBranches")).toHaveLength(2);
  });
});

describe("the full refresh in its place", () => {
  const full = () => asked().includes("loadBranches");

  it.each([
    ["no branch is chosen yet", () => (stores.selectedBranch.value = undefined)],
    ["the rows have not been read", () => (stores.commitList.value = undefined)],
    ["the branches could not be read", () => (stores.graphErrors.value = { loadBranches: "no" })],
    ["the rows could not be read", () => (stores.graphErrors.value = { loadCommits: "" })],
    ["the state has not been read", () => resetRepositoryState()]
  ])("runs while %s", (_, prepare) => {
    prepare();
    filesChanged();
    expect(full()).toBe(true);
  });

  it("runs after the state could not be read", () => {
    filesChanged();
    reply(reads("state").at(-1)!, null, "index.lock exists");
    vscodeApi.postMessage.mockClear();
    filesChanged();
    expect(full()).toBe(true);
  });

  it("runs after something that refs decide could not be read, to try it again", () => {
    show({ kind: "stashes" });
    reply(reads("stashes")[0]!, null, "index.lock exists");
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(true);
    expect(reads("stashes")).toHaveLength(1);
    reply(reads("stashes")[0]!, { kind: "stashes", stashes: [] });
    replyState(loaded);
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(false);
  });

  it("runs after the refs that contain a commit could not be read, to try it again", () => {
    let shown: ReturnType<typeof useContainingRefs> | undefined;
    function Contained() {
      shown = useContainingRefs(HEAD);
      return null;
    }
    act(() => render(h(Contained, {}), container));
    reply(reads("containingRefs")[0]!, null, "index.lock exists");
    expect(shown).toStrictEqual({ refs: null, loading: false });
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(true);
    const refs = { branches: ["main"], tags: [], follows: null };
    reply(reads("containingRefs")[0]!, { kind: "containingRefs", ...refs });
    expect(shown).toStrictEqual({ refs, loading: false });
    replyState(loaded);
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(false);
  });

  it("runs after a commit's change counts could not be read, so that they can be asked for", () => {
    requestCommitStats(REPO, [HEAD]);
    reply(reads("commitStats")[0]!, null, "index.lock exists");
    expect(commitStatsFailed(REPO, HEAD)).toBe(true);

    filesChanged();
    expect(full()).toBe(true);
    expect(commitStatsFailed(REPO, HEAD)).toBe(false);
    replyState(loaded);
    vscodeApi.postMessage.mockClear();

    // Git answered that it has no such commit, which a change to files does not alter.
    requestCommitStats(REPO, [HEAD]);
    reply(reads("commitStats")[0]!, { kind: "commitStats", stats: {} });
    filesChanged();
    expect(full()).toBe(false);
  });

  it.each<[string, Partial<RepositoryState>]>([
    ["HEAD", { head: "topic" }],
    ["a branch", { branches: [{ ...loaded.branches[0]!, hash: "b".repeat(40) }] }],
    ["a tag", { tags: [{ name: "v1", hash: HEAD }] as RepositoryState["tags"] }],
    ["a remote branch", { remoteBranches: [{ name: "origin/main", hash: HEAD }] }],
    ["an operation", { operation: { kind: "merge", id: "m" } }]
  ])("follows when the state read again shows that %s changed too", (_, change) => {
    // As in a repository whose Git directory the editor was told not to watch.
    filesChanged();
    replyRows();
    const moved = { ...loaded, ...change };
    const read = reads("state").at(-1)!;
    vscodeApi.postMessage.mockClear();
    reply(read, { kind: "state", state: structuredClone(moved) });
    expect(repositoryState.value).toStrictEqual(moved);
    expect(asked()).toStrictEqual(["loadBranches", "state", "loadCommits"]);

    // And once is enough.
    const everything = reads("state").at(-1)!;
    vscodeApi.postMessage.mockClear();
    reply(everything, { kind: "state", state: structuredClone(moved) });
    expect(asked()).toStrictEqual([]);
  });

  it("does not follow a change to what is staged or conflicted, which files decide", () => {
    filesChanged();
    replyState({ ...loaded, staged: 2, conflicts: ["a.ts"] });
    expect(repositoryState.value).toMatchObject({ staged: 2 });
    expect(full()).toBe(false);
  });
});

describe("a full refresh around it", () => {
  const moved = { ...loaded, head: "topic" };

  it("is not lost when it is still under way", () => {
    show({ kind: "stashes" });
    act(() => refresh());
    const branches = latestGraphRequest("loadBranches");
    const stashes = reads("stashes").at(-1)!;
    vscodeApi.postMessage.mockClear();

    filesChanged();
    // Only what is read again stops the read before it.
    expect(asked()).toStrictEqual(["cancelRepositoryQuery", "state", "loadCommits"]);
    act(() =>
      handleLoadBranches({
        ...branches,
        branches: ["topic", "main"],
        head: "topic",
        isRepo: true
      })
    );
    expect(stores.headBranch.value).toBe("topic");
    reply(stashes, { kind: "stashes", stashes: [] });

    // What the state says has changed was asked for already.
    const state = reads("state").at(-1)!;
    vscodeApi.postMessage.mockClear();
    reply(state, { kind: "state", state: moved });
    expect(repositoryState.value).toStrictEqual(moved);
    expect(asked()).toStrictEqual([]);
  });

  it("reads everything when it comes right after", () => {
    show({ kind: "stashes" });
    vscodeApi.postMessage.mockClear();
    filesChanged();
    notify({ path: REPO });
    expect(asked()).toEqual(
      expect.arrayContaining(["loadBranches", "state", "loadCommits", "stashes"])
    );
    // The state it asked for replaces the one asked for before.
    const state = reads("state").at(-1)!;
    vscodeApi.postMessage.mockClear();
    reply(state, { kind: "state", state: moved });
    expect(asked()).toStrictEqual([]);
  });

  it("is forgotten with the repository it was for", () => {
    act(() => refresh());
    act(() => selectRepo("/work/other"));
    vscodeApi.postMessage.mockClear();
    filesChanged();
    expect(asked()).toStrictEqual([]);
  });
});
