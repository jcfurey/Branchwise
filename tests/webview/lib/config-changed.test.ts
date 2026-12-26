// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { beforeAll, expect, it } from "vitest";

import type { GitCommitNode } from "@/backend/types";
import type { WebviewConfig } from "@/types";
import { handleCommitDetails } from "@/webview/lib/handler/commit-details";

import { tableOf } from "@tests/webview/components/commit/commit-view-fixtures";
import { vscodeApi } from "@tests/webview/setup";
import { latestGraphRequest, setupWebviewTest } from "@tests/webview/test-utils";

let CommitRow: typeof import("@/webview/components/commit/CommitRow").CommitRow;
let stores: typeof import("@/webview/lib/stores");
let actions: typeof import("@/webview/lib/actions");

beforeAll(async () => {
  setupWebviewTest();
  ({ CommitRow } = await import("@/webview/components/commit/CommitRow"));
  stores = await import("@/webview/lib/stores");
  actions = await import("@/webview/lib/actions");
  const { initRpcHandler } = await import("@/webview/lib/rpc/rpc-handler");
  initRpcHandler(new Map());
});

const changed: WebviewConfig = {
  autoCenterCommitDetailsView: true,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  dateFormat: "Date Only",
  dateSeparators: true,
  dragAndDrop: true,
  graphColours: ["#ff0000"],
  graphStyle: "angular",
  initialLoadCommits: 500,
  issueLinks: [],
  loadMoreCommits: 100,
  markAppliedCommits: true,
  locale: "en",
  rowDensity: "default",
  overviewMarkers: true,
  showChangesColumn: false,
  showCurrentBranchByDefault: false,
  showNearestBranch: true,
  showWorktrees: true,
  singleKeyShortcuts: true
};

function notifyConfig(config: WebviewConfig) {
  window.dispatchEvent(
    new MessageEvent("message", {
      data: { kind: "rpc.notify", id: "config", name: "config.changed", message: config }
    })
  );
}

it("redraws an open graph with changed settings and loads it again", async () => {
  const commit: GitCommitNode = {
    hash: "abc123456789",
    parentHashes: [],
    author: "Author",
    email: "author@example.com",
    date: Date.UTC(2024, 0, 2, 12, 34) / 1000,
    message: "message",
    refs: []
  };
  const container = document.createElement("tbody");
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "main";
  stores.maxCommits.value = 300;
  render(
    h(CommitRow, {
      commit,
      table: tableOf([commit]),
      isHead: false,
      headBranch: null,
      colour: undefined,
      expanded: false,
      onSelect: undefined
    }),
    container
  );
  const dateCell = () => container.querySelector("td[title]");
  expect(dateCell()?.textContent).toMatch(/\d\d:\d\d$/);
  vscodeApi.postMessage.mockClear();

  await act(() => notifyConfig(changed));

  // The date column drops the time, and the larger first page is loaded at once.
  expect(dateCell()?.textContent).not.toMatch(/\d\d:\d\d$/);
  expect(dateCell()?.textContent).toBe(
    dateCell()
      ?.getAttribute("title")
      ?.replace(/ \d\d:\d\d$/, "")
  );
  expect(latestGraphRequest("loadCommits")).toMatchObject({ repo: "/repo", maxCommits: 500 });
  expect(latestGraphRequest("loadBranches")).toMatchObject({ repo: "/repo" });

  // A smaller first page keeps the commits already on screen.
  vscodeApi.postMessage.mockClear();
  await act(() => notifyConfig({ ...changed, initialLoadCommits: 50 }));
  expect(latestGraphRequest("loadCommits")).toMatchObject({ maxCommits: 500 });
  render(null, container);
});

it("reads open details again, whose date follows the settings as the rows' dates do", async () => {
  const hash = "a".repeat(40);
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "main";
  const asked = () =>
    vscodeApi.postMessage.mock.calls
      .map(([message]) => message as { command: string; repo: string; commitHash?: string })
      .filter((message) => message.command === "commitDetails");
  actions.toggleCommitDetails(hash);
  const details = {
    hash,
    parents: [],
    author: "Author",
    email: "author@example.com",
    date: 1000,
    committer: "Author",
    body: "message",
    fileChanges: []
  };
  handleCommitDetails({ ...latestGraphRequest("commitDetails"), commitDetails: details });
  vscodeApi.postMessage.mockClear();

  await act(() => notifyConfig({ ...changed }));
  expect(asked()).toMatchObject([{ repo: "/repo", commitHash: hash }]);
  // What is shown stays until the answer.
  expect(stores.commitDetails.value).toBe(details);
  handleCommitDetails({
    ...latestGraphRequest("commitDetails"),
    commitDetails: { ...details, date: 2000 }
  });
  expect(stores.commitDetails.value).toMatchObject({ date: 2000 });

  // The uncommitted changes read their own data, and closed details need none.
  actions.toggleCommitDetails("*");
  vscodeApi.postMessage.mockClear();
  await act(() => notifyConfig({ ...changed }));
  actions.closeCommitDetails();
  await act(() => notifyConfig({ ...changed }));
  expect(asked()).toStrictEqual([]);
});
