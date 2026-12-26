// @vitest-environment jsdom

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { openActivity } from "@/webview/components/history/ActivityView";
import { closeDialog, openErrorDialog } from "@/webview/lib/actions";
import { activity } from "@/webview/lib/activity";
import { handleActionResult } from "@/webview/lib/handler/action-result";
import { backgroundAction } from "@/webview/lib/workspace-actions";

import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

let remote: typeof import("@/webview/lib/remote-actions");
let stores: typeof import("@/webview/lib/stores");
let Dialog: typeof import("@/webview/components/ui/Dialog").Dialog;

beforeAll(async () => {
  setupWebviewTest();
  remote = await import("@/webview/lib/remote-actions");
  stores = await import("@/webview/lib/stores");
  Dialog = (await import("@/webview/components/ui/Dialog")).Dialog;
});

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  stores.dialog.value = null;
  stores.selectedRepo.value = "/repo";
});

function running() {
  const state = stores.dialog.value;
  if (state?.kind !== "running") {
    throw new Error("no running dialog");
  }
  return state;
}

it.each([
  {
    command: "pushBranch",
    branchName: "main",
    remote: "origin",
    remoteBranch: "main",
    setUpstream: false
  },
  { command: "fetchRemote", remote: null, prune: false },
  {
    command: "repositoryAction",
    action: {
      kind: "deleteRemoteRef",
      remote: "origin",
      name: "x",
      refType: "branch",
      expectedRemoteHash: "a".repeat(40)
    }
  },
  ...(["initialize", "update"] as const).map((operation) => ({
    command: "repositoryAction" as const,
    action: { kind: "submodule", operation, path: "lib" }
  }))
] as const)("offers to stop the network action $command", (command) => {
  remote.sendRemoteAction({ ...command, requestId: "network" } as never, "/repo", "Running");
  running().onCancel!();
  expect(vscodeApi.postMessage).toHaveBeenLastCalledWith({
    command: "cancelAction",
    repo: "/repo",
    requestId: "network"
  });
});

it.each([
  { command: "resetToCommit", commitHash: "c".repeat(40), resetMode: "hard" },
  // This one only copies addresses from .gitmodules into the configuration.
  { command: "repositoryAction", action: { kind: "submodule", operation: "sync", path: "lib" } }
])("does not offer to stop the local action $command", (command) => {
  remote.sendRemoteAction({ ...command, requestId: "local" } as never, "/repo", "Running");
  expect(running().onCancel).toBeUndefined();
});

describe("the fetch of a pull", () => {
  const STOPPED = "The Git operation was cancelled.";

  /** Choose what to pull, which fetches it; returns the fetch the page sent. */
  function pull() {
    remote.openRemoteAction("pull", "main");
    const asked = vscodeApi.postMessage.mock.lastCall![0];
    remote.handleLoadRemotes({
      repo: "/repo",
      requestId: asked.requestId,
      remotes: ["origin"],
      upstream: { remote: "origin", branchName: "main" },
      pushRemote: null,
      status: null
    });
    const form = stores.dialog.value;
    if (form?.kind !== "form") {
      throw new Error("no form");
    }
    form.onSubmit(["origin", "main"]);
    const sent = vscodeApi.postMessage.mock.lastCall![0];
    expect(sent).toMatchObject({
      command: "repositoryAction",
      repo: "/repo",
      action: { kind: "fetch", remote: "origin" }
    });
    return sent;
  }
  const answer = (sent: { repo: string; requestId: string }, status: string | null) =>
    handleActionResult({
      command: "repositoryAction",
      repo: sent.repo,
      requestId: sent.requestId,
      status
    });

  it("can be stopped, and then shows why nothing is pulled", () => {
    const sent = pull();
    expect(running()).toMatchObject({ detail: "/repo\norigin", started: expect.any(Number) });
    running().onCancel!();
    expect(vscodeApi.postMessage).toHaveBeenLastCalledWith({
      command: "cancelAction",
      repo: "/repo",
      requestId: sent.requestId
    });

    answer(sent, STOPPED);
    expect(stores.dialog.value).toMatchObject({ kind: "error", reason: STOPPED });
  });

  it("opens no review once its dialog was hidden, and keeps a failure for later", () => {
    const done = pull();
    closeDialog();
    answer(done, null);
    expect(stores.dialog.value).toBeNull();

    const failed = pull();
    openErrorDialog("something newer");
    const newer = stores.dialog.value;
    answer(failed, "offline");
    expect(stores.dialog.value).toBe(newer);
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
  const syncElsewhere = (operation: "pull" | "push") =>
    backgroundAction("/elsewhere", {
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
  const stopButtons = () =>
    [...container.querySelectorAll("button")].filter(
      (button) => button.textContent === "cancelOperation"
    );

  it.each([
    [
      "a fetch whose dialog was hidden",
      () => {
        remote.sendRemoteAction(
          { command: "fetchRemote", remote: null, prune: false, requestId: "hidden" },
          "/repo"
        );
        closeDialog();
      }
    ],
    [
      "a fetch without a dialog, as in Fetch All",
      () => void backgroundAction("/elsewhere", { kind: "fetch", remote: null })
    ],
    ["a push without a dialog, as in Push All", () => void syncElsewhere("push")]
  ])("stops %s while it runs", (_, start) => {
    act(start);
    const sent = vscodeApi.postMessage.mock.lastCall![0];
    act(() => openActivity());
    expect(stopButtons()).toHaveLength(1);
    act(() => stopButtons()[0]!.click());
    expect(vscodeApi.postMessage).toHaveBeenLastCalledWith({
      command: "cancelAction",
      repo: sent.repo,
      requestId: sent.requestId
    });

    act(() =>
      handleActionResult({
        command: sent.command,
        repo: sent.repo,
        requestId: sent.requestId,
        status: "stopped"
      })
    );
    expect(container.textContent).toContain("stopped");
    expect(stopButtons()).toHaveLength(0);
  });

  it("does not offer to stop a local action", () => {
    act(() => {
      remote.sendRemoteAction({ command: "deleteTag", tagName: "v1", requestId: "tag" }, "/repo");
      openActivity();
    });
    expect(container.textContent).toContain("activityRunning");
    expect(stopButtons()).toHaveLength(0);
  });

  it("does not offer to stop the fast-forwards of Pull All, which fetch nothing", () => {
    act(() => {
      void syncElsewhere("pull");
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
  remote.sendRemoteAction(
    { command: "fetchRemote", remote: "origin", prune: false, requestId: "fetch" },
    "/repo",
    "Running"
  );
  act(() => render(h(Dialog, null), container));
  expect(buttons()).toEqual(["cancelOperation", "hideOperation"]);
  act(() => {
    remote.sendRemoteAction(
      { command: "deleteTag", tagName: "v1", requestId: "tag" },
      "/repo",
      "Running"
    );
  });
  expect(buttons()).toEqual(["hideOperation"]);
  act(() => render(null, container));
  container.remove();
});

it.each([
  ["viewWorkingTreeFile", "openFileChanges"],
  ["viewRangeFile", "compareRevisions"],
  ["viewHistoricalFile", "openHistoricalFile"],
  ["previewFileRestore", "restorePreview"]
])("logs %s under its own activity title", (kind, title) => {
  remote.sendRemoteAction(
    { command: "repositoryAction", requestId: kind, action: { kind } } as never,
    "/repo",
    "Running",
    { background: true }
  );
  expect(activity.value[0]).toMatchObject({ id: kind, title });
});
