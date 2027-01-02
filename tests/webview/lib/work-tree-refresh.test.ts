// @vitest-environment jsdom
// What the page reads again when the extension says that only files in the work tree changed.
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryQuery, RepositoryQueryData, RepositoryState } from "@/backend/types";
import { refresh, selectRepo } from "@/webview/lib/actions";
import { commitStatsFailed, requestCommitStats } from "@/webview/lib/commit-stats";
import { useContainingRefs } from "@/webview/lib/containing-refs";
import { repositoryState } from "@/webview/lib/repository-state";
import { resetRepositoryState } from "@/webview/lib/state-reads";
import * as stores from "@/webview/lib/stores";
import { useRepositoryQuery, useSettledRepositoryQuery } from "@/webview/lib/use-repository-query";

import {
  answer,
  answerQuery,
  latest,
  latestQuery,
  notify,
  posted,
  refuse,
  sent,
  type Sent,
  sentQueries
} from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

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

/** Everything asked for since the record was cleared: the kind of a query, or else the method. */
const asked = () =>
  posted().map((message) => {
    if (message.kind === "rpc.cancel") {
      return "cancel";
    }
    return message.method === "git.query" ? message.params.query.kind : message.method;
  });

const reply = (read: Sent<"git.query">, data: RepositoryQueryData) =>
  act(() => answerQuery(read, data));
const fail = (read: Sent<"git.query">) => act(() => refuse(read, "index.lock exists"));
const replyState = (state: RepositoryState) =>
  reply(latestQuery("state"), { kind: "state", state: structuredClone(state) });
const replyRows = () =>
  act(() =>
    answer(latest("git.commits"), {
      commits: [],
      head: HEAD,
      moreCommitsAvailable: false,
      uncommittedChanges: 1
    })
  );

/** The extension's word that files in the work tree changed, and nothing else. */
const filesChanged = () => act(() => notify("repo.updated", { path: REPO, workTree: true }));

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

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  // The repository is selected anew, which gives up what an earlier test left waiting, and read.
  stores.selectedRepo.value = undefined;
  stores.repoStates.value = {};
  selectRepo(REPO);
  answer(latest("git.branches"), { branches: ["main"], head: "main" });
  replyRows();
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
    expect(asked()).toStrictEqual(["state", "git.commits"]);
  });

  it("leaves what refs and history decide as it was read", () => {
    show(...HISTORY_QUERIES);
    expect(sent("git.query")).toHaveLength(HISTORY_QUERIES.length);
    vscodeApi.postMessage.mockClear();

    filesChanged();
    // The reads still under way go on.
    expect(asked()).toStrictEqual(["state", "git.commits"]);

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
        "git.commits",
        "workingTree",
        "fastForwardPlan",
        "submodulePlan",
        // Each read still waiting for its answer is given up first.
        "cancel",
        "cancel",
        "cancel"
      ].toSorted()
    );
  });

  it("reads the workspace's repositories again", () => {
    function Listing() {
      useSettledRepositoryQuery<"workspace">({ kind: "workspace" });
      return null;
    }
    act(() => render(h(Listing, {}), container));
    reply(latestQuery("workspace"), { kind: "workspace", entries: [] });
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(sentQueries("workspace")).toHaveLength(1);
  });

  it("is taken as any change when the message does not say so with `true`", () => {
    notify("repo.updated", { path: REPO });
    notify("repo.updated", { path: REPO, workTree: "yes" as never });
    expect(sent("git.branches")).toHaveLength(2);
  });
});

describe("the full refresh in its place", () => {
  const full = () => asked().includes("git.branches");

  it.each([
    ["no branch is chosen yet", () => (stores.selectedBranch.value = undefined)],
    ["the rows have not been read", () => (stores.commitList.value = undefined)],
    ["the branches could not be read", () => (stores.graphErrors.value = { branches: "no" })],
    ["the rows could not be read", () => (stores.graphErrors.value = { commits: "" })],
    ["the state has not been read", () => resetRepositoryState()]
  ])("runs while %s", (_, prepare) => {
    prepare();
    filesChanged();
    expect(full()).toBe(true);
  });

  it("runs after the state could not be read", () => {
    filesChanged();
    fail(latestQuery("state"));
    vscodeApi.postMessage.mockClear();
    filesChanged();
    expect(full()).toBe(true);
  });

  it("runs after something that refs decide could not be read, to try it again", () => {
    show({ kind: "stashes" });
    fail(latestQuery("stashes"));
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(true);
    expect(sentQueries("stashes")).toHaveLength(1);
    reply(latestQuery("stashes"), { kind: "stashes", stashes: [] });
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
    fail(latestQuery("containingRefs"));
    expect(shown).toStrictEqual({ refs: null, loading: false });
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(true);
    const refs = { branches: ["main"], tags: [], follows: null };
    reply(latestQuery("containingRefs"), { kind: "containingRefs", ...refs });
    expect(shown).toStrictEqual({ refs, loading: false });
    replyState(loaded);
    vscodeApi.postMessage.mockClear();

    filesChanged();
    expect(full()).toBe(false);
  });

  it("runs after a commit's change counts could not be read, so that they can be asked for", () => {
    requestCommitStats(REPO, [HEAD]);
    fail(latestQuery("commitStats"));
    expect(commitStatsFailed(REPO, HEAD)).toBe(true);

    filesChanged();
    expect(full()).toBe(true);
    expect(commitStatsFailed(REPO, HEAD)).toBe(false);
    replyState(loaded);
    vscodeApi.postMessage.mockClear();

    // Git answered that it has no such commit, which a change to files does not alter.
    requestCommitStats(REPO, [HEAD]);
    reply(latestQuery("commitStats"), { kind: "commitStats", stats: {} });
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
    const read = latestQuery("state");
    vscodeApi.postMessage.mockClear();
    reply(read, { kind: "state", state: structuredClone(moved) });
    expect(repositoryState.value).toStrictEqual(moved);
    expect(asked()).toStrictEqual(["git.branches", "state", "git.commits"]);

    // And once is enough.
    const everything = latestQuery("state");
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
    const branches = latest("git.branches");
    const stashes = latestQuery("stashes");
    vscodeApi.postMessage.mockClear();

    filesChanged();
    // Only what is read again stops the read before it.
    expect(asked()).toStrictEqual(["cancel", "state", "cancel", "git.commits"]);
    act(() => answer(branches, { branches: ["topic", "main"], head: "topic" }));
    expect(stores.headBranch.value).toBe("topic");
    reply(stashes, { kind: "stashes", stashes: [] });

    // What the state says has changed was asked for already.
    const state = latestQuery("state");
    vscodeApi.postMessage.mockClear();
    reply(state, { kind: "state", state: moved });
    expect(repositoryState.value).toStrictEqual(moved);
    expect(asked()).toStrictEqual([]);
  });

  it("reads everything when it comes right after", () => {
    show({ kind: "stashes" });
    vscodeApi.postMessage.mockClear();
    filesChanged();
    act(() => notify("repo.updated", { path: REPO }));
    expect(asked()).toEqual(
      expect.arrayContaining(["git.branches", "state", "git.commits", "stashes"])
    );
    // The state it asked for replaces the one asked for before.
    const state = latestQuery("state");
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
