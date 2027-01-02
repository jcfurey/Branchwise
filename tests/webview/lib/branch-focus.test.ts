// @vitest-environment jsdom
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import {
  focusBranchInGraph,
  loadMoreCommits,
  refresh,
  selectBranch,
  selectRepo,
  setBranchDisplay,
  setFocusDimming,
  toggleBranchFocus
} from "@/webview/lib/actions";
import { refMenu } from "@/webview/lib/menus";
import * as stores from "@/webview/lib/stores";

import { answer, latest, methods } from "@tests/webview/protocol";
import { setupWebviewTest } from "@tests/webview/test-utils";

/** Rows as Git gives them for an empty history. */
const NO_ROWS = { commits: [], head: null, moreCommitsAvailable: false, uncommittedChanges: 0 };
/** What the page has called so far, each method once. */
const called = () => [...new Set(methods())];

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  stores.repoStates.value = {};
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.branchDisplay.value = "filter";
  stores.focusPaused.value = false;
  stores.focusDimming.value = "subtle";
  stores.showRemoteBranch.value = true;
  stores.headBranch.value = "main";
  stores.branchList.value = ["main", "topic"];
  stores.commitList.value = [];
  stores.maxCommits.value = 600;
  vi.clearAllMocks();
});

it("focuses local branch labels without checking out and resumes the selected view mode", () => {
  const rows = stores.commitList.value;
  const ref = { type: "head" as const, name: "topic", hash: "topic-tip" };
  refMenu(ref, false)
    .find((entry) => entry?.title === "focusThisBranch")!
    .onClick();
  expect(stores.branchFocusTarget.value).toBe("topic");
  expect(stores.branchDisplay.value).toBe("focus");
  expect(stores.headBranch.value).toBe("main");
  expect(stores.commitList.value).toBe(rows);
  setBranchDisplay("ancestors");
  toggleBranchFocus();
  expect(stores.focusPaused.value).toBe(true);
  refMenu(ref, false)
    .find((entry) => entry?.title === "focusThisBranch")!
    .onClick();
  expect(stores.focusPaused.value).toBe(false);
  expect(stores.branchDisplay.value).toBe("ancestors");
  expect(called()).toEqual(["repo.save"]);
  expect(
    refMenu({ ...ref, type: "tag" }, false).some((entry) => entry?.title === "focusThisBranch")
  ).toBe(false);
});

it("reveals a hidden remote branch for focus without checkout or fetch", () => {
  stores.showRemoteBranch.value = false;
  refMenu({ type: "remote", name: "origin/topic", hash: "remote-tip" }, false)
    .find((entry) => entry?.title === "focusThisBranch")!
    .onClick();
  expect(stores.branchFocusTarget.value).toBe("remotes/origin/topic");
  expect(stores.showRemoteBranch.value).toBe(true);
  expect(stores.headBranch.value).toBe("main");
  expect(methods().filter((method) => method !== "repo.save")).toEqual([
    "git.branches",
    "git.commits"
  ]);
  expect(latest("git.commits").params).toMatchObject({ branchName: "", showRemoteBranches: true });
});

it("pauses and resumes without replacing loaded history, its target or expansion", () => {
  focusBranchInGraph("topic");
  const rows = stores.commitList.value;
  stores.expandedCommit.value = "old-commit";
  setFocusDimming("strong");
  toggleBranchFocus();
  expect(stores.focusPaused.value).toBe(true);
  expect(stores.branchFocusTarget.value).toBe("topic");
  toggleBranchFocus();
  expect(stores.focusPaused.value).toBe(false);
  expect(stores.focusDimming.value).toBe("strong");
  expect(stores.commitList.value).toBe(rows);
  expect(stores.expandedCommit.value).toBe("old-commit");
  expect(stores.maxCommits.value).toBe(600);
  expect(called()).toEqual(["repo.save"]);
  selectBranch("*");
  toggleBranchFocus();
  expect(stores.branchFocusTarget.value).toBeUndefined();
  expect(stores.focusPaused.value).toBe(false);
});

it("restores the paused target and dimming per repository", () => {
  focusBranchInGraph("topic");
  setFocusDimming("strong");
  toggleBranchFocus();
  selectRepo("/focus-other");
  expect(stores.focusPaused.value).toBe(false);
  expect(stores.focusDimming.value).toBe("subtle");
  selectRepo("/repo");
  answer(latest("git.branches"), { branches: ["main", "topic"], head: "main" });
  expect(stores.branchFocusTarget.value).toBe("topic");
  expect(stores.focusPaused.value).toBe(true);
  expect(stores.focusDimming.value).toBe("strong");
  toggleBranchFocus();
  expect(stores.branchFocusTarget.value).toBe("topic");
  expect(stores.focusPaused.value).toBe(false);
});

it("focuses the current branch from Show All without replacing rows or checking out", () => {
  const rows = stores.commitList.value;
  setBranchDisplay("focus");
  expect(stores.selectedBranch.value).toBe("main");
  selectBranch("topic");
  setBranchDisplay("ancestors");
  expect(stores.commitList.value).toBe(rows);
  expect(stores.maxCommits.value).toBe(600);
  expect(called()).toEqual(["repo.save"]);
  selectBranch("*");
  expect(stores.commitList.value).toBe(rows);
});

it("loads all branches for focus and ignores an older filtered response", () => {
  stores.selectedBranch.value = "main";
  refresh();
  const filtered = latest("git.commits");
  expect(filtered.params.branchName).toBe("main");
  setBranchDisplay("focus");
  const whole = latest("git.commits");
  expect(whole.params.branchName).toBe("");
  answer(filtered, NO_ROWS);
  expect(stores.commitList.value).toBeUndefined();
  answer(whole, NO_ROWS);
  expect(stores.commitList.value).toEqual([]);
  loadMoreCommits();
  const more = latest("git.commits");
  expect(more).not.toBe(whole);
  expect(more.params.branchName).toBe("");
  setBranchDisplay("filter");
  expect(latest("git.commits").params.branchName).toBe("main");
  answer(more, NO_ROWS);
  expect(stores.commitList.value).toBeUndefined();
});

it("restores the view per repository and falls back when the focused branch disappears", () => {
  setBranchDisplay("focus");
  selectRepo("/other");
  expect(stores.branchDisplay.value).toBe("filter");
  selectRepo("/repo");
  expect(stores.branchDisplay.value).toBe("focus");
  answer(latest("git.branches"), { branches: ["main"], head: "main" });
  expect(stores.selectedBranch.value).toBe("main");
  selectBranch("topic");
  refresh();
  answer(latest("git.branches"), { branches: ["main"], head: "main" });
  expect(stores.selectedBranch.value).toBe("main");
});
