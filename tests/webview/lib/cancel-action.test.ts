// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { FileRestorePlan, RepositoryAction } from "@/backend/types";
import { openActivity } from "@/webview/components/history/ActivityView";
import { Dialog } from "@/webview/components/ui/Dialog";
import { activity } from "@/webview/lib/activity";
import { closeDialog, openErrorDialog } from "@/webview/lib/dialogs";
import { openRemoteAction } from "@/webview/lib/remote-actions";
import { startAction } from "@/webview/lib/repository-actions";
import { dialog, selectedRepo } from "@/webview/lib/stores";
import { backgroundAction } from "@/webview/lib/workspace-actions";

import { answer, isCancelled, latest, posted, refuse, settle } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

const STOPPED = "The Git operation was cancelled.";

beforeAll(setupWebviewTest);

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  dialog.value = null;
  selectedRepo.value = "/repo";
});

/** The running dialog on screen. Anything else there fails the test. */
function running() {
  const state = dialog.value;
  if (state?.kind !== "running") {
    throw new Error("no running dialog");
  }
  return state;
}

const sync = (operation: "pull" | "push"): RepositoryAction => ({
  kind: "sync",
  operation,
  plan: {
    branch: "main",
    remote: "origin",
    remoteBranch: "main",
    local: "a".repeat(40),
    remoteHead: "b".repeat(40),
    ahead: 1,
    behind: 0,
    canFastForward: false
  },
  setUpstream: false,
  force: false
});
const submodule = (operation: "initialize" | "update" | "sync"): RepositoryAction => ({
  kind: "submodule",
  operation,
  path: "lib",
  recorded: "a".repeat(40)
});
const addRemote = (fetch: boolean): RepositoryAction => ({
  kind: "addRemote",
  name: "fork",
  url: "https://example.test/fork.git",
  fetch
});
const fetchAll: RepositoryAction = { kind: "fetchRemote", remote: null, prune: false };
const deleteTag: RepositoryAction = { kind: "deleteTag", tagName: "v1" };

it.each<[string, RepositoryAction]>([
  ["pushTag", { kind: "pushTag", tagName: "v1", remote: "origin" }],
  ["fetchRemote", fetchAll],
  ["fetch", { kind: "fetch", remote: "origin" }],
  [
    "deleteRemoteRef",
    {
      kind: "deleteRemoteRef",
      remote: "origin",
      name: "x",
      refType: "branch",
      expectedRemoteHash: "a".repeat(40)
    }
  ],
  [
    "checkoutBranch, which fetches first",
    { kind: "checkoutBranch", branchName: "x", remoteBranch: "origin/x", fetch: true }
  ],
  ["addRemote, which then fetches", addRemote(true)],
  ["sync, as a push", sync("push")],
  ["submodule, to initialize", submodule("initialize")],
  ["submodule, to update", submodule("update")]
])("offers to stop the network action %s", (_, action) => {
  startAction(action, "/repo");
  const request = latest("git.action");
  expect(isCancelled(request)).toBe(false);

  running().onCancel!();

  expect(posted()).toEqual([request, { kind: "rpc.cancel", id: request.id }]);
  // The dialog stays until the host says how the action ended.
  expect(dialog.value?.kind).toBe("running");
  refuse(request, STOPPED, "cancelled");
  expect(dialog.value).toMatchObject({ kind: "error", reason: STOPPED });
  expect(activity.value[0]).toMatchObject({ error: STOPPED });
});

it.each<[string, RepositoryAction]>([
  ["resetToCommit", { kind: "resetToCommit", commitHash: "c".repeat(40), resetMode: "hard" }],
  ["deleteTag", deleteTag],
  ["checkoutBranch", { kind: "checkoutBranch", branchName: "x", remoteBranch: null }],
  [
    "checkoutBranch, without a fetch",
    { kind: "checkoutBranch", branchName: "x", remoteBranch: "origin/x", fetch: false }
  ],
  ["addRemote", addRemote(false)],
  ["sync, as a pull, which fetched before", sync("pull")],
  // This one only copies addresses from .gitmodules into the configuration.
  ["submodule, to sync", submodule("sync")]
])("does not offer to stop the local action %s", (_, action) => {
  startAction(action, "/repo");
  expect(running().onCancel).toBeUndefined();
  expect(activity.value[0]!.onCancel).toBeUndefined();
});

describe("the fetch of a pull", () => {
  /** Choose what to pull, which fetches it; returns the fetch the page sent. */
  function pull() {
    openRemoteAction("pull", "main");
    answer(latest("git.remotes"), {
      remotes: ["origin"],
      upstream: { remote: "origin", branchName: "main" },
      pushRemote: null
    });
    const form = dialog.value;
    if (form?.kind !== "form") {
      throw new Error("no form");
    }
    form.onSubmit(["origin", "main"]);
    const request = latest("git.action");
    expect(request.params).toEqual({ repo: "/repo", action: { kind: "fetch", remote: "origin" } });
    return request;
  }

  it("can be stopped, and then shows why nothing is pulled", () => {
    const request = pull();
    expect(running()).toMatchObject({ detail: "/repo\norigin", started: expect.any(Number) });
    running().onCancel!();
    expect(isCancelled(request)).toBe(true);

    refuse(request, STOPPED, "cancelled");
    expect(dialog.value).toMatchObject({ kind: "error", reason: STOPPED });
  });

  it("opens no review once its dialog was hidden, and keeps a failure for later", () => {
    const done = pull();
    closeDialog();
    settle(done, null);
    expect(dialog.value).toBeNull();

    const failed = pull();
    openErrorDialog("something newer");
    const newer = dialog.value;
    settle(failed, "offline");
    expect(dialog.value).toBe(newer);
    expect(activity.value[0]).toMatchObject({ error: "offline", unseen: true });
  });
});

describe("Git Activity", () => {
  let container: HTMLDivElement;
  beforeEach(() => {
    activity.value = [];
    container = document.createElement("div");
    document.body.append(container);
    act(() => render(h(Dialog, null), container));
  });
  afterEach(() => {
    act(() => render(null, container));
    container.remove();
  });
  const stopButtons = () =>
    [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "cancelOperation"
    );

  it.each([
    [
      "a fetch whose dialog was hidden",
      () => {
        startAction(fetchAll, "/repo");
        closeDialog();
      }
    ],
    [
      "a fetch without a dialog, as in Fetch All",
      () => void backgroundAction("/elsewhere", { kind: "fetch", remote: null })
    ],
    [
      "a push without a dialog, as in Push All",
      () => void backgroundAction("/elsewhere", sync("push"))
    ]
  ])("stops %s while it runs", (_, start) => {
    act(start);
    const request = latest("git.action");
    act(() => openActivity());
    expect(stopButtons()).toHaveLength(1);
    act(() => stopButtons()[0]!.click());
    expect(posted().at(-1)).toEqual({ kind: "rpc.cancel", id: request.id });

    act(() => refuse(request, "stopped", "cancelled"));
    expect(container.textContent).toContain("stopped");
    expect(stopButtons()).toHaveLength(0);
  });

  it("does not offer to stop a local action", () => {
    act(() => {
      startAction(deleteTag, "/repo");
      openActivity();
    });
    expect(container.textContent).toContain("activityRunning");
    expect(stopButtons()).toHaveLength(0);
  });

  it("does not offer to stop the fast-forwards of Pull All, which fetch nothing", () => {
    act(() => {
      void backgroundAction("/elsewhere", sync("pull"));
      openActivity();
    });
    expect(container.textContent).toContain("activityRunning");
    expect(stopButtons()).toHaveLength(0);
  });
});

it("shows Stop Git beside Hide only while a network action runs", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const buttons = () =>
    [...container.querySelectorAll("button")].map((button) => button.textContent);
  startAction(fetchAll, "/repo");
  const fetch = latest("git.action");
  act(() => render(h(Dialog, null), container));
  expect(buttons()).toEqual(["cancelOperation", "hideOperation"]);
  act(() => container.querySelector("button")!.click());
  expect(posted()).toEqual([fetch, { kind: "rpc.cancel", id: fetch.id }]);
  act(() => startAction(deleteTag, "/repo"));
  expect(buttons()).toEqual(["hideOperation"]);
  act(() => render(null, container));
  container.remove();
});

const restorePlan: FileRestorePlan = {
  source: "a",
  sourcePath: "f",
  destination: "f",
  snapshot: "b",
  dirty: false
};

it.each<[RepositoryAction, string]>([
  [{ kind: "viewWorkingTreeFile", path: "f", group: "staged" }, "openFileChanges"],
  [{ kind: "viewRangeFile", left: "a", right: "b", before: "f", after: "f" }, "compareRevisions"],
  [{ kind: "viewHistoricalFile", hash: "a", path: "f" }, "openHistoricalFile"],
  [{ kind: "previewFileRestore", plan: restorePlan }, "restorePreview"]
])("logs $0.kind under its own activity title", (action, title) => {
  startAction(action, "/repo", { background: true });
  expect(activity.value[0]).toMatchObject({ repo: "/repo", title });
});
