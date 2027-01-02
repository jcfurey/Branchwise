// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RepositoryQuery, RepositoryQueryData } from "@/backend/types";
import { refresh } from "@/webview/lib/actions";
import { repositoryRevision, workspaceRevision } from "@/webview/lib/repository-actions";
import { selectedBranch, selectedRepo } from "@/webview/lib/stores";
import { useRepositoryQuery } from "@/webview/lib/use-repository-query";

import { answerQuery, posted, refuse, sent, type Sent } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

type Shown = ReturnType<typeof useRepositoryQuery>;

/** What each component on the page shows, by its name. */
let shown: Record<string, Shown> = {};
let container: HTMLDivElement;

function Asks({ name, query, repo }: { name: string; query: RepositoryQuery; repo?: string }) {
  shown[name] = useRepositoryQuery(query, repo ?? selectedRepo.value);
  return null;
}

/** Put exactly these components on the page, each asking its query. */
function show(...asking: Array<{ name: string; query: RepositoryQuery; repo?: string }>) {
  act(() =>
    render(
      h("div", {}, ...asking.map((props) => h(Asks, { key: props.name, ...props }))),
      container
    )
  );
}

const reads = () => sent("git.query");
const cancels = () => posted().filter((message) => message.kind === "rpc.cancel");

function answer(read: Sent<"git.query">, data: RepositoryQueryData) {
  act(() => answerQuery(read, data));
}
function fail(read: Sent<"git.query">, reason: string) {
  act(() => refuse(read, reason));
}

const bump = () =>
  act(() => {
    repositoryRevision.value++;
  });

const forecast: RepositoryQuery = { kind: "conflictForecast", scope: "local" };
const conflicts = (...branches: string[]): RepositoryQueryData => ({
  kind: "conflictForecast",
  conflicts: branches.map((branch) => ({
    branch,
    remote: false,
    files: ["a.ts"],
    committer: "Ada",
    date: 1
  }))
});
const files = (...paths: string[]): RepositoryQueryData => ({
  kind: "workingTree",
  files: paths.map((path) => ({ path, oldPath: path, group: "unstaged", status: "M" }))
});

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  shown = {};
  selectedRepo.value = "/work/app";
  selectedBranch.value = undefined;
  container = document.createElement("div");
  document.body.append(container);
  vscodeApi.postMessage.mockClear();
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  vi.restoreAllMocks();
});

describe("an answer that says what the last one did", () => {
  it("leaves the very object that is shown", () => {
    show({ name: "graph", query: forecast });
    answer(reads()[0]!, conflicts("topic"));
    const first = shown["graph"]!.data;
    expect(first).toMatchObject({ conflicts: [{ branch: "topic" }] });

    bump();
    expect(shown["graph"]!.loading).toBe(true);
    answer(reads().at(-1)!, conflicts("topic"));
    expect(shown["graph"]!.loading).toBe(false);
    expect(shown["graph"]!.data).toBe(first);

    bump();
    answer(reads().at(-1)!, conflicts("topic", "other"));
    expect(shown["graph"]!.data).toMatchObject({
      conflicts: [{ branch: "topic" }, { branch: "other" }]
    });
  });

  it("still ends an error, and is not taken for the answer about another query", () => {
    show({ name: "graph", query: forecast });
    fail(reads()[0]!, "index.lock exists");
    expect(shown["graph"]).toMatchObject({ data: null, error: "index.lock exists" });

    bump();
    answer(reads().at(-1)!, conflicts());
    expect(shown["graph"]).toMatchObject({ data: conflicts(), error: null });
    const local = shown["graph"]!.data;

    show({ name: "graph", query: { kind: "conflictForecast", scope: "localAndRemote" } });
    expect(shown["graph"]!.data).toBeNull();
    answer(reads().at(-1)!, conflicts());
    expect(shown["graph"]!.data).toStrictEqual(local);
  });
});

describe("two components asking the same", () => {
  const both = () => show({ name: "graph", query: forecast }, { name: "pane", query: forecast });

  it("share one read, and both show its answer", () => {
    both();
    expect(reads()).toHaveLength(1);
    expect([shown["graph"]!.loading, shown["pane"]!.loading]).toStrictEqual([true, true]);

    answer(reads()[0]!, conflicts("topic"));
    expect(shown["graph"]!.data).toMatchObject({ conflicts: [{ branch: "topic" }] });
    expect(shown["pane"]!.data).toStrictEqual(shown["graph"]!.data);
  });

  it("keep the read while one of them waits for it, and stop it with the last", () => {
    both();
    show({ name: "pane", query: forecast });
    expect(cancels()).toHaveLength(0);

    show();
    expect(cancels()).toStrictEqual([{ kind: "rpc.cancel", id: reads()[0]!.id }]);
  });

  it("stop that read and start one more when the repository changes meanwhile", () => {
    both();
    bump();
    expect(reads()).toHaveLength(2);
    expect(cancels()).toMatchObject([{ id: reads()[0]!.id }]);

    // The answer to the first is too late for both.
    answer(reads()[0]!, conflicts("old"));
    expect(shown["graph"]!.data).toBeNull();
    answer(reads()[1]!, conflicts("new"));
    expect(shown["pane"]!.data).toMatchObject({ conflicts: [{ branch: "new" }] });
  });

  it("read apart when they ask about different repositories", () => {
    show(
      { name: "graph", query: forecast },
      { name: "dialog", query: forecast, repo: "/work/other" }
    );
    expect(reads().map((read) => read.params.repo)).toStrictEqual(["/work/app", "/work/other"]);
  });

  it("read once more for the one that comes back after leaving", () => {
    show({ name: "graph", query: forecast });
    answer(reads()[0]!, conflicts("topic"));
    show();
    show({ name: "graph", query: forecast });
    expect(reads()).toHaveLength(2);
  });
});

describe("a component that arrives once the answer is there", () => {
  it("is shown the answer of the graph beside it without another read", () => {
    show({ name: "graph", query: forecast });
    answer(reads()[0]!, conflicts("topic"));

    show({ name: "graph", query: forecast }, { name: "pane", query: forecast });
    expect(reads()).toHaveLength(1);
    expect(shown["pane"]).toMatchObject({
      data: { conflicts: [{ branch: "topic" }] },
      loading: false
    });

    // The next change is one read for both.
    bump();
    expect(reads()).toHaveLength(2);
  });

  it("reads again after a read that failed, and both show what that finds", () => {
    show({ name: "graph", query: forecast });
    fail(reads()[0]!, "index.lock exists");

    show({ name: "graph", query: forecast }, { name: "pane", query: forecast });
    expect(reads()).toHaveLength(2);
    answer(reads()[1]!, conflicts("topic"));
    expect(shown["graph"]).toMatchObject({ error: null, data: { conflicts: [{}] } });
    expect(shown["pane"]).toMatchObject({ error: null, data: { conflicts: [{}] } });
  });

  it("reads again what files in the work tree decide, which change without a word", () => {
    const workingTree: RepositoryQuery = { kind: "workingTree" };
    show({ name: "row", query: workingTree });
    answer(reads()[0]!, files("a.ts"));

    show({ name: "row", query: workingTree }, { name: "pane", query: workingTree });
    expect(reads()).toHaveLength(2);
    answer(reads()[1]!, files("a.ts", "b.ts"));
    expect(shown["pane"]!.data).toMatchObject({ files: [{ path: "a.ts" }, { path: "b.ts" }] });
  });
});

it("reads only what is about another repository again after work done elsewhere", () => {
  const plan: RepositoryQuery = { kind: "fastForwardPlan" };
  show({ name: "shown", query: plan }, { name: "other", query: plan, repo: "/work/other" });
  vscodeApi.postMessage.mockClear();
  act(() => {
    workspaceRevision.value++;
  });
  expect(reads().map((read) => read.params.repo)).toStrictEqual(["/work/other"]);
});

it("asks again for a repository that stays on show while the graph moves to another", () => {
  show({ name: "dialog", query: forecast, repo: "/work/other" });
  // The answer to a question asked before the move is dropped.
  act(() => {
    selectedRepo.value = "/work/third";
  });
  expect(reads()).toHaveLength(2);
  answer(reads()[1]!, conflicts("topic"));
  expect(shown["dialog"]).toMatchObject({ loading: false, data: { conflicts: [{}] } });
});

it("asks again about the repository shown after every refresh", () => {
  show({ name: "graph", query: forecast }, { name: "row", query: { kind: "workingTree" } });
  answer(reads()[0]!, conflicts());
  answer(reads()[1]!, files());
  vscodeApi.postMessage.mockClear();

  act(() => refresh());
  expect(reads().map((read) => read.params.query.kind)).toStrictEqual([
    "state",
    "conflictForecast",
    "workingTree"
  ]);
});
