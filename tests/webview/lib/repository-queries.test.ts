// @vitest-environment jsdom

import { batch, effect } from "@preact/signals";
import { Fragment, h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  BisectState,
  RepositoryAction,
  RepositoryQueryData,
  RepositoryState,
  StashDetails
} from "@/backend/types";
import { Dialog } from "@/webview/components/ui/Dialog";
import { closeDialog, openErrorDialog } from "@/webview/lib/dialogs";
import {
  openRepositoryManager,
  requestPanelQuery,
  requestRepositoryQuery
} from "@/webview/lib/queries";
import { confirmRepositoryAction, sendRepositoryAction } from "@/webview/lib/repository-actions";
import { repositoryState, repositoryStateError } from "@/webview/lib/repository-state";
import { requestRepositoryState, resetRepositoryState } from "@/webview/lib/state-reads";
import { dialog, selectedRepo } from "@/webview/lib/stores";

import {
  answerQuery,
  deliver,
  isCancelled,
  latest,
  posted,
  refuse,
  sent,
  type Sent
} from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

const newest = () => latest("git.query");
const cancels = () => posted().filter((message) => message.kind === "rpc.cancel");
const cancelOf = (request: Sent) => ({ kind: "rpc.cancel", id: request.id });

/** Play the extension's reply to `request`: its data, or why there is none. */
const reply = (request: Sent<"git.query">, data: RepositoryQueryData) =>
  act(() => answerQuery(request, data));
const fail = (request: Sent, reason: string) => act(() => refuse(request, reason));
/** A failure that does not say why, which no extension of this build sends. */
const garble = (request: Sent) =>
  act(() => deliver({ kind: "rpc.response", id: request.id, success: false }));
const MALFORMED = "Malformed response to an RPC request";

const loaded: RepositoryState = {
  head: "trunk",
  branches: [],
  remoteBranches: [],
  remotes: [{ name: "upstream", fetchUrls: ["/srv/upstream"], pushUrls: [] }],
  pushDefault: null,
  tags: [],
  worktrees: [],
  operation: null,
  conflicts: [],
  staged: 0
};
const stateOf = (state: RepositoryState): RepositoryQueryData => ({ kind: "state", state });
const noStashes: RepositoryQueryData = { kind: "stashes", stashes: [] };

let host: HTMLDivElement;

beforeAll(() => {
  setupWebviewTest();
});
beforeEach(() => {
  selectedRepo.value = "/work";
  // Settle whatever an earlier test left waiting before counting messages.
  dialog.value = null;
  resetRepositoryState();
  vscodeApi.postMessage.mockClear();
  host = document.createElement("div");
  document.body.append(host);
});
afterEach(() => {
  act(() => render(null, host));
  host.remove();
});

describe("the repository state", () => {
  it("shows a loaded state without an error", () => {
    requestRepositoryState();
    expect(newest()).toEqual({
      kind: "rpc.request",
      id: expect.any(String),
      method: "git.query",
      params: { repo: "/work", query: { kind: "state" } }
    });
    reply(newest(), stateOf(loaded));
    expect(repositoryState.value).toBe(loaded);
    expect(repositoryStateError.value).toBeNull();
  });

  it("keeps a shown state under the failure of a later read", () => {
    repositoryState.value = loaded;
    requestRepositoryState();
    fail(newest(), "index.lock exists");
    // One passing failure must not empty the Branches pane.
    expect(repositoryState.value).toBe(loaded);
    expect(repositoryStateError.value).toBe("index.lock exists");
  });

  it("has nothing to keep when the first read of a repository fails", () => {
    requestRepositoryState();
    fail(newest(), "not a repository");
    expect(repositoryState.value).toBeNull();
    expect(repositoryStateError.value).toBe("not a repository");
  });

  it("keeps the very object when a reload brings the same state", () => {
    repositoryState.value = loaded;
    let runs = 0;
    const stop = effect(() => {
      void repositoryState.value;
      runs += 1;
    });
    requestRepositoryState();
    // The same data, as a new object with its keys in another order.
    reply(newest(), stateOf(Object.fromEntries(Object.entries(loaded).toReversed()) as never));
    expect(repositoryState.value).toBe(loaded);
    expect(runs).toBe(1);

    requestRepositoryState();
    const changed = { ...loaded, staged: loaded.staged + 1 };
    reply(newest(), stateOf(changed));
    expect(repositoryState.value).toEqual(changed);
    expect(runs).toBe(2);
    stop();
  });

  it("keeps the shown state on screen until the reload answers", () => {
    repositoryState.value = loaded;
    requestRepositoryState();
    expect(repositoryState.value).toBe(loaded);
  });

  it("treats a successful answer of another kind as nothing loaded", () => {
    repositoryStateError.value = "earlier";
    requestRepositoryState();
    reply(newest(), noStashes);
    expect(repositoryState.value).toBeNull();
    expect(repositoryStateError.value).toBeNull();
  });

  it("cancels the read it supersedes before asking again", () => {
    requestRepositoryState();
    const first = newest();
    requestRepositoryState();
    expect(posted().slice(-2)).toEqual([cancelOf(first), newest()]);
    expect(newest().params.query).toEqual({ kind: "state" });
    expect(newest().id).not.toBe(first.id);
    reply(first, stateOf(loaded));
    expect(repositoryState.value).toBeNull();
  });

  it("does not cancel a read that has already been answered", () => {
    requestRepositoryState();
    fail(newest(), "failed once");
    requestRepositoryState();
    resetRepositoryState();
    requestRepositoryState();
    expect(cancels()).toHaveLength(1);
  });

  it("forgets the state, cancelling a pending read once", () => {
    requestRepositoryState();
    const pending = newest();
    repositoryState.value = loaded;
    repositoryStateError.value = "stale";
    resetRepositoryState();
    expect(cancels()).toEqual([cancelOf(pending)]);
    expect(repositoryState.value).toBeNull();
    expect(repositoryStateError.value).toBeNull();
    resetRepositoryState();
    expect(cancels()).toHaveLength(1);
  });

  it("ignores its arguments when used as a click handler", () => {
    const onClick: (event: MouseEvent) => void = requestRepositoryState;
    onClick(new MouseEvent("click"));
    expect(newest().params).toEqual({ repo: "/work", query: { kind: "state" } });
  });

  it("ends the read on an answer for a repository no longer shown, without showing it", () => {
    requestRepositoryState();
    const pending = newest();
    selectedRepo.value = "/elsewhere";
    reply(pending, stateOf(loaded));
    expect(repositoryState.value).toBeNull();
    selectedRepo.value = "/work";
    vscodeApi.postMessage.mockClear();
    requestRepositoryState();
    resetRepositoryState();
    expect(posted()).toEqual([newest(), cancelOf(newest())]);
  });

  it("updates the state and its error in one notification", () => {
    repositoryState.value = loaded;
    const seen: Array<[RepositoryState | null, string | null]> = [];
    const stop = effect(() => {
      seen.push([repositoryState.value, repositoryStateError.value]);
    });
    requestRepositoryState();
    fail(newest(), "gone");
    requestRepositoryState();
    reply(newest(), stateOf(loaded));
    stop();
    expect(seen).toEqual([
      [loaded, null],
      [loaded, "gone"],
      [loaded, null]
    ]);
  });
});

describe("reads behind a loading dialog", () => {
  it("shows the loading dialog and asks for the data", () => {
    const received = vi.fn();
    requestRepositoryQuery({ kind: "stashes" }, received);
    expect(dialog.value).toMatchObject({ kind: "running", message: "loadingRepository" });
    expect(dialog.value).not.toHaveProperty("onCancel");
    expect(newest().params).toEqual({ repo: "/work", query: { kind: "stashes" } });
  });

  it("closes the loading dialog, then hands over the data", () => {
    let shownDuringCallback: unknown = "unset";
    requestRepositoryQuery({ kind: "stashes" }, (data) => {
      shownDuringCallback = dialog.value;
      expect(data).toEqual(noStashes);
    });
    reply(newest(), noStashes);
    expect(shownDuringCallback).toBeNull();
    expect(dialog.value).toBeNull();
  });

  it("cancels the read as soon as its dialog is closed", () => {
    const received = vi.fn();
    requestRepositoryQuery({ kind: "stashes" }, received);
    const read = newest();
    closeDialog();
    expect(posted().at(-1)).toEqual(cancelOf(read));
    reply(read, noStashes);
    expect(received).not.toHaveBeenCalled();
    expect(dialog.value).toBeNull();
  });

  it("cancels the read when another repository is selected under the same dialog", () => {
    requestRepositoryQuery({ kind: "stashes" }, vi.fn());
    const read = newest();
    selectedRepo.value = "/other";
    expect(cancels()).toEqual([cancelOf(read)]);
  });

  it("cancels an earlier read before posting the next, even inside a batch", () => {
    const first = vi.fn();
    const second = vi.fn();
    requestRepositoryQuery({ kind: "stashes" }, first);
    const earlier = newest();
    batch(() => requestRepositoryQuery({ kind: "state" }, second));
    expect(posted().slice(-2)).toEqual([cancelOf(earlier), newest()]);
    expect(newest().params.query).toEqual({ kind: "state" });
    expect(cancels()).toHaveLength(1);
    reply(newest(), stateOf(loaded));
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(stateOf(loaded));
  });

  it("turns a failure into an error dialog, also when it does not say why", () => {
    const received = vi.fn();
    requestRepositoryQuery({ kind: "stashes" }, received);
    fail(newest(), "boom");
    expect(dialog.value).toMatchObject({
      kind: "error",
      message: "unableToLoadRepository",
      reason: "boom"
    });
    requestRepositoryQuery({ kind: "stashes" }, received);
    garble(newest());
    expect(dialog.value).toMatchObject({
      kind: "error",
      message: "unableToLoadRepository",
      reason: MALFORMED
    });
    expect(received).not.toHaveBeenCalled();
  });

  it("shows a refused plan under the name of what it was for", () => {
    const received = vi.fn();
    // A read that plans an action names the dialog it would open.
    requestRepositoryQuery({ kind: "splitPlan", target: "abc" }, received, "/work", "Split Commit");
    fail(newest(), "A merge commit cannot be split.");
    expect(dialog.value).toMatchObject({
      kind: "error",
      message: "Split Commit",
      reason: "A merge commit cannot be split."
    });

    // There is always a reason to show under it: that name alone would say nothing.
    requestRepositoryQuery({ kind: "splitPlan", target: "abc" }, received, "/work", "Split Commit");
    garble(newest());
    expect(dialog.value).toMatchObject({
      kind: "error",
      message: "Split Commit",
      reason: MALFORMED
    });
    expect(received).not.toHaveBeenCalled();
  });

  it("reads only the selected repository", () => {
    requestRepositoryQuery({ kind: "stashes" }, vi.fn(), "/elsewhere");
    expect(posted()).toEqual([]);
    expect(dialog.value).toBeNull();
  });

  it("leaves a dialog opened meanwhile in place when a late answer comes", () => {
    const received = vi.fn();
    requestRepositoryQuery({ kind: "stashes" }, received);
    const read = newest();
    openErrorDialog("something else");
    const newer = dialog.value;
    reply(read, noStashes);
    expect(dialog.value).toBe(newer);
    expect(received).not.toHaveBeenCalled();
  });
});

describe("panel reads", () => {
  it("delivers one answer and has nothing left to cancel afterwards", () => {
    const receive = vi.fn();
    const dispose = requestPanelQuery({ kind: "stashes" }, receive);
    const read = newest();
    fail(read, "err");
    reply(read, noStashes);
    dispose();
    dispose();
    expect(receive).toHaveBeenCalledOnce();
    expect(receive).toHaveBeenCalledWith(null, "err");
    expect(cancels()).toEqual([]);
  });

  it("cancels once when disposed while waiting, and drops the late answer", () => {
    const receive = vi.fn();
    const dispose = requestPanelQuery({ kind: "workingTree" }, receive);
    const read = newest();
    dispose();
    dispose();
    expect(cancels()).toEqual([cancelOf(read)]);
    reply(read, { kind: "workingTree", files: [] });
    expect(receive).not.toHaveBeenCalled();
  });

  it("is not affected by dialogs opening and closing", () => {
    const receive = vi.fn();
    requestPanelQuery({ kind: "stashes" }, receive);
    const read = newest();
    openErrorDialog("x");
    closeDialog();
    reply(read, noStashes);
    expect(cancels()).toEqual([]);
    expect(receive).toHaveBeenCalledOnce();
  });

  it("keeps waiting when an answer names another request", () => {
    const receive = vi.fn();
    const dispose = requestPanelQuery({ kind: "stashes" }, receive);
    const read = newest();
    reply({ ...read, id: "impostor" }, noStashes);
    expect(receive).not.toHaveBeenCalled();
    dispose();
    expect(cancels()).toEqual([cancelOf(read)]);
    requestPanelQuery({ kind: "stashes" }, receive);
    // The answer to the read that was given up is not taken for that of the next.
    reply(read, noStashes);
    expect(receive).not.toHaveBeenCalled();
    reply(newest(), noStashes);
    expect(receive).toHaveBeenCalledExactlyOnceWith(noStashes, null);
  });

  it("reads another repository for the one shown, until the view moves", () => {
    const receive = vi.fn();
    requestPanelQuery({ kind: "cleanupPlan" }, receive, "/parent");
    reply(newest(), noStashes);
    expect(receive).toHaveBeenCalledOnce();
    requestPanelQuery({ kind: "cleanupPlan" }, receive, "/parent");
    const read = newest();
    selectedRepo.value = "/elsewhere";
    reply(read, noStashes);
    expect(receive).toHaveBeenCalledOnce();
  });

  it("delivers a detached read whatever is shown by then", () => {
    const receive = vi.fn();
    requestPanelQuery({ kind: "cleanupPlan" }, receive, "/parent", true);
    const read = newest();
    selectedRepo.value = "/elsewhere";
    reply(read, noStashes);
    expect(receive).toHaveBeenCalledOnce();
  });

  it("with nothing shown, delivers only while nothing is still shown", () => {
    selectedRepo.value = undefined;
    const receive = vi.fn();
    requestPanelQuery({ kind: "stashes" }, receive, "/parent");
    reply(newest(), noStashes);
    expect(receive).toHaveBeenCalledOnce();
    requestPanelQuery({ kind: "stashes" }, receive, "/parent");
    const read = newest();
    selectedRepo.value = "/work";
    reply(read, noStashes);
    expect(receive).toHaveBeenCalledOnce();
  });
});

describe("without a selected repository", () => {
  it("posts nothing and opens nothing", () => {
    selectedRepo.value = undefined;
    const draw = vi.fn();
    requestRepositoryState();
    requestPanelQuery({ kind: "stashes" }, vi.fn())();
    sendRepositoryAction({ kind: "fetch", remote: null });
    openRepositoryManager("title", draw);
    requestRepositoryQuery({ kind: "stashes" }, vi.fn());
    expect(posted()).toEqual([]);
    expect(dialog.value).toBeNull();
    expect(draw).not.toHaveBeenCalled();
  });
});

describe("request ids", () => {
  it("are never reused, whatever is asked", () => {
    requestPanelQuery({ kind: "stashes" }, vi.fn());
    requestRepositoryState();
    requestRepositoryQuery({ kind: "stashes" }, vi.fn());
    sendRepositoryAction({ kind: "viewWorkingTreeFile", path: "a.txt", group: "unstaged" });
    const ids = [...sent("git.query"), ...sent("git.action")].map(({ id }) => id);
    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
  });
});

describe("managers", () => {
  it("renders the loaded state for the repository it was opened in", () => {
    const draw = vi.fn((_state: RepositoryState, _repo: string) => "drawn");
    openRepositoryManager("Remotes", draw);
    reply(newest(), stateOf(loaded));
    expect(draw).toHaveBeenCalledWith(loaded, "/work");
    expect(dialog.value).toMatchObject({
      kind: "content",
      message: "Remotes",
      content: "drawn",
      wide: false
    });
    expect(repositoryState.value).toBeNull();
  });

  it("opens nothing for data of another kind", () => {
    const draw = vi.fn();
    openRepositoryManager("t", draw);
    reply(newest(), noStashes);
    expect(draw).not.toHaveBeenCalled();
    expect(dialog.value).toBeNull();
  });
});

describe("actions", () => {
  it("shows progress for a network action, with a way to stop it", () => {
    sendRepositoryAction({ kind: "fetch", remote: null });
    expect(latest("git.action")).toEqual({
      kind: "rpc.request",
      id: expect.any(String),
      method: "git.action",
      params: { repo: "/work", action: { kind: "fetch", remote: null } }
    });
    const shown = dialog.value;
    expect(shown).toMatchObject({ kind: "running", message: "fetch", detail: "/work" });
    if (shown?.kind !== "running") {
      throw new Error("no running dialog");
    }
    shown.onCancel!();
    expect(isCancelled(latest("git.action"))).toBe(true);
  });

  it("runs a file view in another repository without touching the dialog", () => {
    sendRepositoryAction({ kind: "viewHistoricalFile", hash: "h", path: "p" }, "/other");
    expect(latest("git.action").params).toEqual({
      repo: "/other",
      action: { kind: "viewHistoricalFile", hash: "h", path: "p" }
    });
    expect(dialog.value).toBeNull();
  });

  it("keeps the open dialog while a background action runs", () => {
    openErrorDialog("keep me");
    const open = dialog.value;
    sendRepositoryAction({ kind: "viewWorkingTreeFile", path: "a.txt", group: "staged" });
    expect(latest("git.action").params.repo).toBe("/work");
    expect(dialog.value).toBe(open);
  });

  it("refuses an action meant for the shown repository when another is named", () => {
    openErrorDialog("for /work");
    sendRepositoryAction({ kind: "removeRemote", name: "x" }, "/other");
    expect(posted()).toEqual([]);
    expect(dialog.value).toBeNull();
  });
});

describe("confirmations", () => {
  const stash = { ref: "stash@{0}", hash: "f".repeat(40), message: "wip" } as StashDetails;
  const bisect = {} as BisectState;

  it.each<[string, RepositoryAction, boolean]>([
    ["apply stash", { kind: "stash", operation: "apply", stash, reinstateIndex: true }, false],
    ["inspect stash", { kind: "stash", operation: "inspect", stash, reinstateIndex: false }, false],
    ["mark bad", { kind: "bisectMark", state: bisect, mark: "bad" }, false],
    ["mark skip", { kind: "bisectMark", state: bisect, mark: "skip" }, false],
    ["rebase", { kind: "rebase", branch: "b", onto: "refs/heads/o", expectedHead: "e" }, true],
    [
      "submodule",
      { kind: "submodule", operation: "update", path: "m", recorded: "r".repeat(40) },
      false
    ]
  ])("%s starts on Cancel: %s", (label, action, destructive) => {
    act(() => {
      render(h(Dialog, null), host);
      confirmRepositoryAction(label, label, action);
    });
    expect(dialog.value).toMatchObject({ kind: "form", inputs: [], source: null, destructive });
    const cancelButton = host.querySelector("[data-dialog-cancel]");
    expect(cancelButton !== null && document.activeElement === cancelButton).toBe(destructive);
  });

  it("asks with the given message and sends the action for the repository it was opened in", () => {
    const question = h(Fragment, null, "Remove ", h("b", null, "origin"), "?");
    confirmRepositoryAction(
      question,
      "Remove Remote",
      { kind: "removeRemote", name: "origin" },
      "/work"
    );
    const form = dialog.value;
    if (form?.kind !== "form") {
      throw new Error("no confirmation");
    }
    expect(form).toMatchObject({ message: question, action: "Remove Remote", destructive: true });
    form.onSubmit([]);
    expect(latest("git.action").params).toEqual({
      repo: "/work",
      action: { kind: "removeRemote", name: "origin" }
    });
  });

  it("opens without a repository, and then sends nothing", () => {
    selectedRepo.value = undefined;
    confirmRepositoryAction("Sure?", "Yes", { kind: "fetch", remote: null });
    const form = dialog.value;
    expect(form?.kind).toBe("form");
    if (form?.kind === "form") {
      form.onSubmit([]);
    }
    expect(posted()).toEqual([]);
  });
});
