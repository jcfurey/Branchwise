// @vitest-environment jsdom

import { type ComponentType, h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, expect, it } from "vitest";

import type { RepositoryState } from "@/backend/types";

import { actions as sentActions, answerQuery, latestQuery } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

// What a window that only shows the repository leaves out, beside the menus (host-features.test.ts).

let RefsPane: ComponentType;
let RepositoryStatus: ComponentType;
let dialogs: typeof import("@/webview/lib/dialogs");
let features: typeof import("@/webview/lib/host-features");
let repository: typeof import("@/webview/lib/repository-state");
let actions: typeof import("@/webview/lib/repository-actions");
let stores: typeof import("@/webview/lib/stores");
let container: HTMLDivElement;

const branch = (name: string, upstream: string, behind: number) => ({
  name,
  hash: name.charCodeAt(0).toString(16).repeat(20),
  upstream,
  ahead: 1,
  behind,
  gone: false,
  date: 0,
  merged: false
});
/** In the middle of a cherry-pick with a conflict, with something to pull and to push. */
const state: RepositoryState = {
  remotes: [{ name: "origin", fetchUrls: ["https://example.test/repo.git"], pushUrls: [] }],
  pushDefault: null,
  branches: [branch("feature", "origin/feature", 0), branch("main", "origin/main", 2)],
  remoteBranches: [{ name: "origin/main", hash: "a".repeat(40) }],
  tags: [{ name: "v1", hash: "1".repeat(40) }],
  worktrees: [],
  head: "main",
  operation: null,
  conflicts: [],
  staged: 0
};
const picking: RepositoryState = {
  ...state,
  operation: { kind: "cherry-pick", id: "b".repeat(40) } as RepositoryState["operation"],
  conflicts: ["f"]
};

beforeAll(async () => {
  setupWebviewTest();
  ({ RefsPane } = await import("@/webview/components/repository/RefsPane"));
  ({ RepositoryStatus } = await import("@/webview/components/repository/RepositoryStatus"));
  dialogs = await import("@/webview/lib/dialogs");
  features = await import("@/webview/lib/host-features");
  repository = await import("@/webview/lib/repository-state");
  actions = await import("@/webview/lib/repository-actions");
  stores = await import("@/webview/lib/stores");
});

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.showRemoteBranch.value = true;
  stores.commitHead.value = "a".repeat(40);
  stores.contextMenu.value = null;
  features.hostFeatures.value = { actions: false, editorViews: false };
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  features.hostFeatures.value = { actions: true, editorViews: true };
});

function show(component: ComponentType, shown: RepositoryState) {
  repository.repositoryState.value = shown;
  act(() => render(h(component, {}), container));
}
const buttons = () => [...container.querySelectorAll("button")];
const names = () =>
  buttons().map((button) => button.getAttribute("aria-label") ?? button.textContent);

it("keeps what the status strip says and drops its buttons", () => {
  show(RepositoryStatus, state);
  expect(container.textContent).toContain("main");
  expect(buttons()).toEqual([]);
  show(RepositoryStatus, picking);
  expect(container.textContent).toContain("operationInProgress");
  expect(container.querySelector("[data-conflicted-files]")?.textContent).toBe("f");
  expect(buttons()).toEqual([]);

  act(() => {
    features.hostFeatures.value = { actions: true, editorViews: true };
  });
  expect(names()).toEqual(
    expect.arrayContaining(["abortOperation", "openConflict", "stageResolution"])
  );
});

it("leaves no button in the Branches pane that asks for a change", () => {
  show(RefsPane, state);
  const stash = { ref: "stash@{0}", hash: "5".repeat(40), message: "WIP" };
  act(() => answerQuery(latestQuery("stashes"), { kind: "stashes", stashes: [stash] }));
  const text = names().join("\n");
  for (const gone of ["checkout", "createBranchHere", "addRemote", "fetch", "saveStash", "Short"]) {
    expect(text).not.toContain(gone);
  }
  expect(text).toContain("showInGraph");

  vscodeApi.postMessage.mockClear();
  for (const button of buttons()) {
    act(() => button.click());
  }
  expect(stores.dialog.value).toBeNull();
  // The stash's contents, which its row opens.
  expect(sentActions()).toEqual([
    { repo: "/repo", action: { kind: "stash", operation: "inspect", stash, reinstateIndex: false } }
  ]);
});

it("opens no menu when nothing in it is left", () => {
  const open = (looks: boolean) => {
    const event = new MouseEvent("contextmenu", { cancelable: true, clientX: 5 });
    act(() => dialogs.openContextMenu(event, "row", [{ title: "Entry", onClick() {}, looks }]));
    // The browser's own menu has nothing to do with the page either.
    expect(event.defaultPrevented).toBe(true);
    return stores.contextMenu.value;
  };
  expect(open(false)).toBeNull();
  expect(open(true)?.entries).toHaveLength(1);
});

it("explains itself when something still asks for a change", () => {
  let error: string | null = null;
  act(() => {
    actions.sendRepositoryAction({ kind: "undoSafetyNet", id: "1" }, "/repo", (reason) => {
      error = reason;
    });
  });
  expect(error).toBe("readOnlyWindow");
  expect(sentActions()).toEqual([]);
});
