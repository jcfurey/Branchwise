// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { GraphView } from "@/webview/layout/GraphView";
import { refresh, selectRepo, toggleCommitDetails } from "@/webview/lib/actions";
import { emptyFilter, historyFilter, restoreScroll } from "@/webview/lib/navigation";
import * as stores from "@/webview/lib/stores";

import { answer, latest, refuse } from "@tests/webview/protocol";
import { setupWebviewTest } from "@tests/webview/test-utils";

let container: HTMLDivElement;
beforeAll(() => setupWebviewTest());
beforeEach(() => {
  stores.graphErrors.value = {};
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.branchDisplay.value = "filter";
  stores.commitList.value = undefined;
  stores.commitHead.value = null;
  stores.expandedCommit.value = null;
  stores.dialog.value = null;
  stores.repoStates.value = {};
  historyFilter.value = emptyFilter();
  restoreScroll.value = null;
  container = document.createElement("div");
  document.body.append(container);
  vi.clearAllMocks();
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
});

it("shows Git failures with Retry, then recovers to the normal empty-repository view", () => {
  refresh();
  act(() => {
    refuse(latest("git.commits"), "fatal: repository unavailable");
    render(h(GraphView, {}), container);
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "fatal: repository unavailable"
  );
  expect(container.textContent).not.toContain("noCommits");
  const failed = latest("git.commits");
  const retry = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "retry"
  );
  expect(retry).toBeDefined();
  act(() => retry!.click());
  const request = latest("git.commits");
  expect(request.id).not.toBe(failed.id);
  expect(stores.graphErrors.value.commits).toBeUndefined();
  act(() =>
    answer(request, {
      commits: [],
      head: null,
      moreCommitsAvailable: false,
      uncommittedChanges: 0
    })
  );
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.textContent).toContain("noCommits");
});

it("shows branch-loading errors even when no commit request could be made", () => {
  stores.selectedBranch.value = undefined;
  refresh();
  act(() => {
    refuse(latest("git.branches"), "Git executable not found");
    render(h(GraphView, {}), container);
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Git executable not found");
  act(() => selectRepo("/other"));
  expect(stores.graphErrors.value).toEqual({});
  expect(container.querySelector('[role="alert"]')).toBeNull();
});

it("ignores stale graph errors and keeps independent branch and commit failures", () => {
  refresh();
  const previous = latest("git.commits");
  refresh();
  refuse(previous, "outdated");
  expect(stores.graphErrors.value.commits).toBeUndefined();
  refuse(latest("git.commits"), "commits failed");
  refuse(latest("git.branches"), "branches failed");
  expect(stores.graphErrors.value).toEqual({
    branches: "branches failed",
    commits: "commits failed"
  });
});

it("does not let a stale details exception close a newer selection", () => {
  toggleCommitDetails("first");
  const previous = latest("git.commitDetails");
  toggleCommitDetails("second");
  refuse(previous, "old error");
  expect(stores.expandedCommit.value).toBe("second");
  expect(stores.dialog.value).toBeNull();
  refuse(latest("git.commitDetails"), "current error");
  expect(stores.expandedCommit.value).toBeNull();
  expect(stores.dialog.value).toMatchObject({ kind: "error", reason: "current error" });
});
