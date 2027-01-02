// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { GitRepoState, WebviewConfig } from "@/types";
import { openErrorDialog } from "@/webview/lib/actions";
import { repoListError } from "@/webview/lib/load-repos";
import { historyFilter, workspaceVisible } from "@/webview/lib/navigation";
import { repositoryRevision } from "@/webview/lib/repository-actions";
import {
  branchList,
  commitList,
  contextMenu,
  dialog,
  maxCommits,
  repoStates,
  selectedBranch,
  selectedRepo
} from "@/webview/lib/stores";
import { repoListStore } from "@/webview/lib/stores/repo-list.store";
import { getWebviewConfig } from "@/webview/lib/webview-config";

import {
  answer,
  deliver,
  latest,
  latestQuery,
  methods,
  notify,
  paramsOf,
  posted,
  refuse,
  sent
} from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

// The picker's own behaviour is tested with its module; here only the way to it.
const goTo = vi.hoisted(() => ({ openGoTo: vi.fn(), revealChoice: vi.fn() }));
vi.mock("@/webview/lib/go-to", () => goTo);

/** Exceptions that escaped the message listener, reported as window `error` events. */
const listenerErrors: unknown[] = [];

function recordListenerError(event: ErrorEvent) {
  listenerErrors.push(event.error);
  event.preventDefault();
}

beforeAll(setupWebviewTest);

beforeEach(() => {
  listenerErrors.length = 0;
  window.addEventListener("error", recordListenerError);
  selectedRepo.value = "/a";
  selectedBranch.value = "main";
  repoStates.value = {};
  contextMenu.value = null;
  dialog.value = null;
  vscodeApi.postMessage.mockClear();
  vscodeApi.setState.mockClear();
  goTo.openGoTo.mockReset();
  goTo.revealChoice.mockReset();
});

afterEach(() => {
  window.removeEventListener("error", recordListenerError);
  vi.restoreAllMocks();
});

/** Send a notification whose payload the types would refuse. */
function send(name: string, message: unknown) {
  deliver({ kind: "rpc.notify", id: "note", name, message });
}

/** The reads of a full reload, in the order the page asks for them. */
const RELOAD = ["git.branches", "git.query", "git.commits"];

describe("view.showPane", () => {
  beforeEach(() => {
    workspaceVisible.value = false;
  });

  it("opens the workspace pane and remembers it, once", () => {
    notify("view.showPane", { pane: "workspace" });

    expect(workspaceVisible.value).toBe(true);
    expect(vscodeApi.setState).toHaveBeenCalledOnce();
    expect(vscodeApi.setState).toHaveBeenCalledWith(
      expect.objectContaining({ navigation: expect.objectContaining({ workspace: true }) })
    );

    notify("view.showPane", { pane: "workspace" });
    notify("view.showPane", { pane: "refs" });
    expect(vscodeApi.setState).toHaveBeenCalledOnce();
    expect(posted()).toEqual([]);
  });

  it.each([
    ["no payload", null],
    ["an unknown pane", { pane: "bogus" }],
    ["an inherited property name", { pane: "toString" }],
    ["no pane", {}],
    ["a pane that is not a string", { pane: 1 }],
    ["a bare pane name", "workspace"]
  ])("ignores a payload with %s", (_, message) => {
    send("view.showPane", message);

    expect(workspaceVisible.value).toBe(false);
    expect(vscodeApi.setState).not.toHaveBeenCalled();
    expect(listenerErrors).toEqual([]);
  });
});

describe("view.goTo and view.reveal", () => {
  it("ask for the picker, whatever the payload", () => {
    notify("view.goTo", null);
    send("view.goTo", { anything: 1 });
    expect(goTo.openGoTo).toHaveBeenCalledTimes(2);
  });

  it("show the commit chosen in the picker", () => {
    notify("view.reveal", { repo: "/work/app", hash: "abc" });
    expect(goTo.revealChoice).toHaveBeenCalledExactlyOnceWith("/work/app", "abc", false);
  });

  it("open the details of a commit revealed from an editor line, and only when asked", () => {
    notify("view.reveal", { repo: "/work/app", hash: "abc", details: true });
    send("view.reveal", { repo: "/work/app", hash: "def", details: "yes" });
    expect(goTo.revealChoice.mock.calls).toEqual([
      ["/work/app", "abc", true],
      ["/work/app", "def", false]
    ]);
  });

  it.each([
    ["no payload", null],
    ["no hash", { repo: "/work/app" }],
    ["no repository", { hash: "abc" }],
    ["a hash that is not a string", { repo: "/work/app", hash: 1 }]
  ])("ignore a reveal with %s", (_, message) => {
    send("view.reveal", message);
    expect(goTo.revealChoice).not.toHaveBeenCalled();
    expect(listenerErrors).toEqual([]);
  });
});

describe("view.history", () => {
  it("switches repositories before following a file's history", () => {
    openErrorDialog("left open");

    notify("view.history", { repo: "/second", path: "dir/a.txt" });

    expect(selectedRepo.value).toBe("/second");
    expect(dialog.value).toBeNull();
    expect(historyFilter.value).toMatchObject({ path: "dir/a.txt", revision: "", follow: true });

    vscodeApi.postMessage.mockClear();
    notify("view.history", { repo: "/second", path: "b.txt" });
    expect(historyFilter.value).toMatchObject({ path: "b.txt", follow: true });
    expect(posted()).toEqual([]);
  });

  it("follows the history of a file's lines, from the revision the host names", () => {
    notify("view.history", { repo: "/lines", path: "src/a.ts", lines: { start: 10, end: 20 } });
    expect(selectedRepo.value).toBe("/lines");
    expect(historyFilter.value).toMatchObject({
      path: "src/a.ts",
      lines: "10,20",
      revision: "",
      follow: false
    });

    const lines = { start: 3, end: 3 };
    notify("view.history", { repo: "/lines", path: "src/a.ts", lines, revision: "abc^" });
    expect(historyFilter.value).toMatchObject({ lines: "3,3", revision: "abc^" });
  });

  it.each([
    ["no payload", null],
    ["no path", { repo: "/b" }],
    ["no repository", { path: "a.txt" }],
    ["a path that is not a string", { repo: "/b", path: 1 }]
  ])("ignores a payload with %s", (_, message) => {
    const filter = historyFilter.value;

    send("view.history", message);

    expect(selectedRepo.value).toBe("/a");
    expect(historyFilter.value).toBe(filter);
    expect(listenerErrors).toEqual([]);
  });
});

describe("view.refresh", () => {
  it("reloads the selected repository and keeps the rows until answers come", () => {
    const rows = [
      { hash: "c1", parentHashes: [], author: "A", email: "a@a", date: 0, message: "m", refs: [] }
    ];
    commitList.value = rows;

    notify("view.refresh", null);

    expect(methods()).toEqual(RELOAD);
    expect(latest("git.branches").params.repo).toBe("/a");
    expect(latestQuery("state").params.repo).toBe("/a");
    expect(latest("git.commits").params).toMatchObject({ repo: "/a", branchName: "main" });
    expect(commitList.value).toBe(rows);
  });

  it("does nothing without a repository", () => {
    selectedRepo.value = undefined;
    notify("view.refresh", null);
    expect(posted()).toEqual([]);
  });
});

describe("repo.select", () => {
  beforeEach(() => {
    repoListStore.add({ name: "a", path: "/a" });
  });

  it("adds the repository to the picker before selecting it", () => {
    const add = vi.spyOn(repoListStore, "add");
    let addsWhenOpened: number | undefined;
    vscodeApi.postMessage.mockImplementation((message: { method?: string }) => {
      if (message.method === "repo.open") {
        addsWhenOpened = add.mock.calls.length;
      }
    });

    notify("repo.select", { name: "n", path: "/n" });
    vscodeApi.postMessage.mockReset();

    expect(selectedRepo.value).toBe("/n");
    expect(repoListStore.get()).toContainEqual({ name: "n", path: "/n" });
    expect(add).toHaveBeenCalledExactlyOnceWith({ name: "n", path: "/n" });
    expect(addsWhenOpened).toBe(1);
  });

  it("switches the graph and loads branches for the repository, listed once", () => {
    commitList.value = [];

    notify("repo.select", { name: "child", path: "/a/child" });

    expect(selectedRepo.value).toBe("/a/child");
    expect(selectedBranch.value).toBeUndefined();
    expect(commitList.value).toBeUndefined();
    expect(paramsOf("git.branches")).toEqual([
      { repo: "/a/child", showRemoteBranches: true, hiddenRemotes: [] }
    ]);

    notify("repo.select", { name: "child", path: "/a/child" });
    expect(repoListStore.get()?.filter((repo) => repo.path === "/a/child")).toEqual([
      { name: "child", path: "/a/child" }
    ]);
  });

  it("renames the entry of the repository already selected, and sends nothing", () => {
    notify("repo.select", { name: "a-renamed", path: "/a" });

    expect(repoListStore.get()?.filter((repo) => repo.path === "/a")).toEqual([
      { name: "a-renamed", path: "/a" }
    ]);
    expect(selectedRepo.value).toBe("/a");
    expect(posted()).toEqual([]);
  });

  it.each([
    ["no payload", null],
    ["no path", { name: "nopath" }],
    ["a path that is not a string", { name: "x", path: 5 }],
    ["no name", { path: "/nameless" }],
    ["an array", [{ name: "x", path: "/x" }]]
  ])("ignores a payload with %s", (_, message) => {
    const before = repoListStore.get();

    send("repo.select", message);

    expect(repoListStore.get()).toBe(before);
    expect(selectedRepo.value).toBe("/a");
    expect(posted()).toEqual([]);
    expect(listenerErrors).toEqual([]);
  });
});

describe("repo.rescan", () => {
  /** Let the scan's continuation store its result. */
  const afterScan = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("scans again without waiting, and fills the picker with the answer", async () => {
    repoListError.value = "old";

    notify("repo.rescan", null);

    expect(repoListError.value).toBeUndefined();
    expect(paramsOf("repo.scan")).toEqual([null]);
    answer(latest("repo.scan"), { repos: [{ name: "z", path: "/z" }] });
    await vi.waitFor(() => {
      expect(repoListStore.get()).toEqual([{ name: "z", path: "/z" }]);
    });
  });

  it("has the Workspace pane read again once the answer is in", async () => {
    // The pane lists the same repositories with a read of its own, which follows the revision.
    const before = repositoryRevision.value;

    notify("repo.rescan", null);
    expect(repositoryRevision.value).toBe(before);
    answer(latest("repo.scan"), { repos: [{ name: "new", path: "/new" }] });

    await vi.waitFor(() => {
      expect(repositoryRevision.value).toBe(before + 1);
    });
    expect(repoListStore.get()).toEqual([{ name: "new", path: "/new" }]);
  });

  it("reports a failed scan and keeps the list shown", async () => {
    notify("repo.rescan", null);
    answer(latest("repo.scan"), { repos: [{ name: "z", path: "/z" }] });
    await afterScan();

    notify("repo.rescan", null);
    refuse(latest("repo.scan"), "scan failed");

    await vi.waitFor(() => {
      expect(repoListError.value).toBe("scan failed");
    });
    expect(repoListStore.get()).toEqual([{ name: "z", path: "/z" }]);
  });

  it("starts a scan for each notification, whatever the payload", async () => {
    send("repo.rescan", null);
    send("repo.rescan", undefined);
    send("repo.rescan", { anything: true });

    expect(methods()).toEqual(["repo.scan", "repo.scan", "repo.scan"]);
    for (const scan of sent("repo.scan")) {
      answer(scan, { repos: [] });
    }
    await afterScan();
  });
});

describe("repo.updated", () => {
  it("reloads the selected repository before the dispatch returns", () => {
    notify("repo.updated", { path: "/a" });

    expect(methods()).toEqual(RELOAD);
    expect(latest("git.branches").params.repo).toBe("/a");
    expect(latestQuery("state").params.repo).toBe("/a");
    expect(latest("git.commits").params).toMatchObject({ repo: "/a", branchName: "main" });
  });

  it("ignores another path, a path that differs only in form, and a page with no selection", () => {
    notify("repo.updated", { path: "/b" });
    notify("repo.updated", { path: "/a/" });
    selectedRepo.value = undefined;
    notify("repo.updated", { path: "/a" });

    expect(posted()).toEqual([]);
  });

  it.each([
    ["no payload", null],
    ["no path", {}],
    ["a path that is not a string", { path: 1 }]
  ])("ignores a payload with %s", (_, message) => {
    send("repo.updated", message);

    expect(posted()).toEqual([]);
    expect(listenerErrors).toEqual([]);
  });
});

describe("repo.state", () => {
  it("takes the record of the repository it names", () => {
    const state: GitRepoState = { columnWidths: [1, 2, 3, 4], pinnedBranches: ["main"] };

    notify("repo.state", { repo: "/b", state });

    expect(repoStates.value).toEqual({ "/b": { ...state, hiddenRemotes: [] } });
    expect(posted()).toEqual([]);
  });

  it.each([
    ["no payload", null],
    ["no state", { repo: "/a" }],
    ["a state that is a list", { repo: "/a", state: [] }],
    ["no repository", { state: { columnWidths: null } }]
  ])("ignores a payload with %s", (_, message) => {
    const before = repoStates.value;

    send("repo.state", message);

    expect(repoStates.value).toBe(before);
    expect(listenerErrors).toEqual([]);
  });
});

describe("config.changed", () => {
  it("passes the payload itself to the settings", () => {
    const config: WebviewConfig = { ...getWebviewConfig(), initialLoadCommits: 500 };
    maxCommits.value = 300;

    notify("config.changed", config);

    expect(getWebviewConfig()).toBe(config);
    expect(maxCommits.value).toBe(500);
    expect(latest("git.commits").params).toMatchObject({ repo: "/a", maxCommits: 500 });
  });

  it.each([
    ["null", null],
    ["a string", "text"],
    ["a number", 42],
    ["an array", []]
  ])("ignores a payload that is %s", (_, message) => {
    const config = getWebviewConfig();
    maxCommits.value = 300;

    send("config.changed", message);

    expect(getWebviewConfig()).toBe(config);
    expect(maxCommits.value).toBe(300);
    expect(posted()).toEqual([]);
    expect(listenerErrors).toEqual([]);
  });
});

describe("the envelope", () => {
  const refresh = { name: "repo.updated", message: { path: "/a" } };

  it.each([
    ["an unknown name", { kind: "rpc.notify", id: "x", ...refresh, name: "repo.deleted" }],
    ["a name in another case", { kind: "rpc.notify", id: "x", ...refresh, name: "Repo.Updated" }],
    ["an inherited property name", { kind: "rpc.notify", id: "x", ...refresh, name: "toString" }],
    ["the prototype's name", { kind: "rpc.notify", id: "x", ...refresh, name: "__proto__" }],
    ["no id", { kind: "rpc.notify", ...refresh }],
    ["an id that is a number", { kind: "rpc.notify", id: 1, ...refresh }],
    ["no name", { kind: "rpc.notify", id: "x", message: { path: "/a" } }],
    ["a name that is a number", { kind: "rpc.notify", id: "x", ...refresh, name: 3 }],
    ["no message", { kind: "rpc.notify", id: "x", name: "repo.updated" }],
    ["another kind", { kind: "rpc.notification", id: "x", ...refresh }]
  ])("makes a notification with %s one to ignore", (_, data) => {
    expect(() => deliver(data)).not.toThrow();

    expect(posted()).toEqual([]);
    expect(listenerErrors).toEqual([]);
  });

  it.each([
    ["an empty id", { kind: "rpc.notify", id: "", ...refresh }],
    ["response fields", { kind: "rpc.notify", id: "x", success: true, result: 1, ...refresh }],
    ["a field it does not know", { kind: "rpc.notify", id: "x", command: "refresh", ...refresh }]
  ])("lets a notification with %s through", (_, data) => {
    deliver(data);

    expect(methods()).toEqual(RELOAD);
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["a string", "view.refresh"],
    ["a number", 3],
    ["an array", []],
    ["a message of no known kind", { command: "refresh" }],
    ["a request", { kind: "rpc.request", id: "q", method: "repo.scan", params: null }],
    ["an answer to nothing", { kind: "rpc.response", id: "x", success: true, result: 1 }]
  ])("is missing from %s, which changes nothing", (_, data) => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const look = () => [
      selectedRepo.value,
      branchList.value,
      commitList.value,
      dialog.value,
      repoStates.value
    ];
    const before = look();

    expect(() => deliver(data)).not.toThrow();

    expect(listenerErrors).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(posted()).toEqual([]);
    expect(look()).toEqual(before);
  });
});

it("handles later messages after an action throws", () => {
  const failure = new Error("broken action");
  goTo.revealChoice.mockImplementationOnce(() => {
    throw failure;
  });

  expect(() => notify("view.reveal", { repo: "/a", hash: "abc" })).not.toThrow();
  notify("repo.updated", { path: "/a" });

  // The exception is reported like any other page error, not swallowed.
  expect(listenerErrors).toEqual([failure]);
  expect(methods()).toEqual(RELOAD);
});
