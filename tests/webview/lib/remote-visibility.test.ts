// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  focusBranchInGraph,
  receiveRepoState,
  refresh,
  selectBranch,
  selectRepo,
  setRemoteVisible,
  setShowRemoteBranch
} from "@/webview/lib/actions";
import * as stores from "@/webview/lib/stores";

import { answer, latest, methods, paramsOf } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.branchDisplay.value = "filter";
  stores.headBranch.value = "main";
  stores.branchList.value = ["main", "remotes/origin/main", "remotes/other/main"];
  stores.repoStates.value = { "/repo": { columnWidths: [100, 300, 100, 100, 100] } };
  stores.showRemoteBranch.value = true;
  stores.commitList.value = [];
  stores.maxCommits.value = 600;
  vi.clearAllMocks();
});

it("persists individual choices per repository and preserves them through the global toggle", () => {
  setRemoteVisible("origin", false);
  expect(stores.hiddenRemotes.value).toEqual(["origin"]);
  expect(paramsOf("repo.save")).toContainEqual({
    repo: "/repo",
    state: { hiddenRemotes: ["origin"] }
  });
  setShowRemoteBranch(false);
  setShowRemoteBranch(true);
  expect(stores.hiddenRemotes.value).toEqual(["origin"]);
  expect(latest("git.commits").params).toMatchObject({
    hiddenRemotes: ["origin"],
    showRemoteBranches: true,
    maxCommits: 600
  });
  selectRepo("/other");
  expect(stores.hiddenRemotes.value).toEqual([]);
  selectRepo("/repo");
  expect(stores.hiddenRemotes.value).toEqual(["origin"]);
});

it("clears a hidden focus target and reveals only the requested remote when selected or focused", () => {
  focusBranchInGraph("remotes/origin/main");
  setRemoteVisible("origin", false);
  expect(stores.selectedBranch.value).toBe("*");
  expect(stores.branchFocusTarget.value).toBeUndefined();
  setRemoteVisible("other", false);
  selectBranch("remotes/origin/main");
  expect(stores.hiddenRemotes.value).toEqual(["other"]);
  expect(stores.branchFocusTarget.value).toBe("remotes/origin/main");
  setRemoteVisible("origin", false);
  setShowRemoteBranch(false);
  focusBranchInGraph("remotes/origin/main");
  expect(stores.showRemoteBranch.value).toBe(true);
  expect(stores.hiddenRemotes.value).toEqual(["other"]);
  expect(stores.branchFocusTarget.value).toBe("remotes/origin/main");
  expect(stores.headBranch.value).toBe("main");
  expect(new Set(methods())).toEqual(new Set(["git.branches", "git.commits", "repo.save"]));
});

it("ignores history and branch replies from older remote visibility choices", () => {
  const page = { commits: [], moreCommitsAvailable: false, uncommittedChanges: 0 };
  refresh();
  const oldCommits = latest("git.commits");
  const oldBranches = latest("git.branches");
  setRemoteVisible("origin", false);
  const rows = stores.commitList.value;
  const branches = stores.branchList.value;
  answer(oldCommits, { ...page, head: "old" });
  answer(oldBranches, { branches: ["old"], head: "old" });
  expect(stores.commitList.value).toBe(rows);
  expect(stores.branchList.value).toBe(branches);
  answer(latest("git.commits"), { ...page, head: "current" });
  answer(latest("git.branches"), { branches: ["main"], head: "main" });
  expect(stores.commitHead.value).toBe("current");
  expect(stores.branchList.value).toEqual(["main"]);

  // A choice that is not followed by reads of its own makes the answers to come stale too.
  refresh();
  stores.showRemoteBranch.value = false;
  answer(latest("git.commits"), { ...page, head: "old" });
  answer(latest("git.branches"), { branches: ["old"], head: "old" });
  expect(stores.commitHead.value).toBe("current");
  expect(stores.branchList.value).toEqual(["main"]);
});

it("restores saved remote choices and widths before accepting the graph for a reopened panel", () => {
  stores.repoStates.value = {};
  stores.selectedBranch.value = undefined;
  stores.commitList.value = undefined;
  receiveRepoState("/repo", { columnWidths: [90, 80, 80, 80], hiddenRemotes: ["origin"] });
  expect(stores.hiddenRemotes.value).toEqual(["origin"]);
  expect(stores.columnWidths.value).toEqual([90, 80, 80, 80]);
  const read = latest("git.branches");
  expect(read.params.hiddenRemotes).toEqual(["origin"]);
  answer(read, { branches: ["main"], head: "main" });
  expect(latest("git.commits").params.hiddenRemotes).toEqual(["origin"]);
});

it("applies migrated preferences without resetting column widths or another repository's graph", () => {
  stores.repoStates.value = { "/repo": { columnWidths: [90, 80, 80, 80] } };
  const widths = stores.columnWidths.value;
  receiveRepoState("/repo", { columnWidths: null, hiddenRemotes: ["team/mirror"] });
  expect(stores.columnWidths.value).toBe(widths);
  expect(latest("git.commits").params.hiddenRemotes).toEqual(["team/mirror"]);
  vi.clearAllMocks();
  receiveRepoState("/other", { columnWidths: null, hiddenRemotes: ["origin"] });
  expect(stores.repoStates.value["/other"]?.hiddenRemotes).toEqual(["origin"]);
  expect(stores.hiddenRemotes.value).toEqual(["team/mirror"]);
  expect(vscodeApi.postMessage).not.toHaveBeenCalled();
});
