// @vitest-environment jsdom
// What becomes of a Git action once the host has answered it.
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { RepositoryAction } from "@/backend/types";
import { selectRepo } from "@/webview/lib/actions";
import { activity } from "@/webview/lib/activity";
import { closeDialog, openErrorDialog, openRunningDialog } from "@/webview/lib/dialogs";
import { sendRepositoryAction, startAction } from "@/webview/lib/repository-actions";
import { repositoryRevision, workspaceRevision } from "@/webview/lib/repository-state";
import * as stores from "@/webview/lib/stores";
import { backgroundAction } from "@/webview/lib/workspace-actions";

import { latest, methods, posted, sent, type Sent, settle } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

beforeAll(setupWebviewTest);

beforeEach(() => {
  stores.selectedRepo.value = "/r";
  stores.selectedBranch.value = "main";
  stores.branchDisplay.value = "filter";
  stores.repoStates.value = {};
  stores.dialog.value = null;
  stores.contextMenu.value = null;
  activity.value = [];
  vscodeApi.postMessage.mockClear();
});

/** The reads of a full reload of the graph, in the order the page asks for them. */
const RELOAD = ["git.branches", "git.query", "git.commits"];

/** Answer `request`, and say which repository each read that follows is for. */
function readsAfter(request: Sent<"git.action">, error: string | null) {
  vscodeApi.postMessage.mockClear();
  settle(request, error);
  const reads = [...sent("git.branches"), ...sent("git.query"), ...sent("git.commits")];
  expect(methods()).toEqual(reads.length === 0 ? [] : RELOAD);
  return reads.map((read) => read.params.repo);
}

const COMMIT = "c".repeat(40);
const deleteTag: RepositoryAction = { kind: "deleteTag", tagName: "v1" };
const view: RepositoryAction = {
  kind: "viewRangeFile",
  left: "a",
  right: "b",
  before: "f",
  after: "f"
};
/** An action sent to a parent repository that changes the submodule shown, `/r`. */
const submoduleUpdate: RepositoryAction = {
  kind: "submodule",
  operation: "update",
  path: "child",
  recorded: "a".repeat(40)
};

/** Send an action to the repository shown, or to `repo`, and return the request. */
function send(action: RepositoryAction, repo?: string) {
  sendRepositoryAction(action, repo);
  return latest("git.action");
}

describe("the failure title", () => {
  it.each<[RepositoryAction, string]>([
    [{ kind: "removeRemote", name: "old" }, "unableToRunGitAction"],
    [
      { kind: "addTag", tagName: "v1", commitHash: COMMIT, lightweight: true, message: "" },
      "unableToAddTag"
    ],
    [{ kind: "checkoutBranch", branchName: "a", remoteBranch: null }, "unableToCheckoutBranch"],
    [{ kind: "checkoutCommit", commitHash: COMMIT }, "unableToCheckoutCommit"],
    [{ kind: "cherrypickCommit", commitHash: COMMIT, parentIndex: 0 }, "unableToCherryPick"],
    [{ kind: "createBranch", commitHash: COMMIT, branchName: "a" }, "unableToCreateBranch"],
    [{ kind: "deleteBranch", branchName: "a", forceDelete: false }, "unableToDeleteBranch"],
    [deleteTag, "unableToDeleteTag"],
    [{ kind: "mergeBranch", branchName: "a", createNewCommit: false }, "unableToMergeBranch"],
    [{ kind: "mergeCommit", commitHash: COMMIT, createNewCommit: false }, "unableToMergeCommit"],
    [{ kind: "pushTag", tagName: "v1", remote: "origin" }, "unableToPushTag"],
    [{ kind: "fetchRemote", remote: null, prune: false }, "unableToFetch"],
    [{ kind: "renameBranch", oldName: "a", newName: "b" }, "unableToRenameBranch"],
    [{ kind: "resetToCommit", commitHash: COMMIT, resetMode: "mixed" }, "unableToReset"],
    [{ kind: "revertCommit", commitHash: COMMIT, parentIndex: 0 }, "unableToRevert"]
  ])("of $0.kind is $1", (action, title) => {
    settle(send(action), "why");
    expect(stores.dialog.value).toMatchObject({ kind: "error", message: title, reason: "why" });
  });

  it("comes from the strings in place when the failure is shown", () => {
    const standard = window.l10n;
    const strings = new Proxy({} as typeof window.l10n, {
      get: (_target, key) => (key === "unableToFetch" ? "Fetch failed" : String(key))
    });
    const request = send({ kind: "fetchRemote", remote: null, prune: false });
    Object.defineProperty(window, "l10n", { value: strings, configurable: true });
    try {
      settle(request, "offline");
      expect(stores.dialog.value).toMatchObject({ message: "Fetch failed", reason: "offline" });
    } finally {
      Object.defineProperty(window, "l10n", { value: standard, configurable: true });
    }
  });
});

describe("the running dialog", () => {
  it("stays while the graph reloads, and then shows the failure", () => {
    const request = send(deleteTag);
    const running = stores.dialog.value;
    expect(running?.kind).toBe("running");
    let shownDuringReload: unknown;
    vscodeApi.postMessage.mockImplementationOnce(() => {
      shownDuringReload = stores.dialog.value;
    });

    expect(readsAfter(request, "failed!")).toEqual(["/r", "/r", "/r"]);

    expect(shownDuringReload).toBe(running);
    expect(stores.dialog.value).toMatchObject({
      kind: "error",
      message: "unableToDeleteTag",
      reason: "failed!"
    });
    expect(activity.value).toEqual([
      expect.objectContaining({ error: "failed!", finished: expect.any(Number) })
    ]);
    expect(activity.value[0]!.unseen).toBeUndefined();
  });

  it("closes when the action succeeds, with the graph reloaded", () => {
    const request = send({ kind: "createBranch", commitHash: COMMIT, branchName: "topic" });

    expect(readsAfter(request, null)).toEqual(["/r", "/r", "/r"]);

    expect(stores.dialog.value).toBeNull();
    expect(activity.value[0]).toMatchObject({ error: null, finished: expect.any(Number) });
  });

  // In each of these, nothing on screen belongs to the action any more.
  it.each<[string, () => void]>([
    ["was hidden", closeDialog],
    ["was replaced", () => openErrorDialog("something newer")],
    [
      "was hidden, in another repository",
      () => {
        closeDialog();
        selectRepo("/other");
      }
    ],
    [
      "was replaced, in another repository",
      () => {
        selectRepo("/other");
        openRunningDialog("something newer");
      }
    ]
  ])("that %s leaves what shows now alone, and a failure to Git Activity", (_, leave) => {
    const done = send(deleteTag);
    leave();
    const shown = stores.dialog.value;
    settle(done, null);
    expect(stores.dialog.value).toBe(shown);
    expect(activity.value[0]!.unseen).toBeUndefined();

    stores.dialog.value = null;
    selectRepo("/r");
    const failed = send(deleteTag);
    leave();
    const newer = stores.dialog.value;
    settle(failed, "failed!");
    expect(stores.dialog.value).toBe(newer);
    expect(activity.value[0]).toMatchObject({ error: "failed!", unseen: true });
  });

  it("closes in another repository too, and keeps the failure for Git Activity", () => {
    const request = send(deleteTag);
    // The selection alone moves on here; choosing a repository closes the dialog itself.
    stores.selectedRepo.value = "/other";
    expect(stores.dialog.value?.kind).toBe("running");

    settle(request, "failed!");

    expect(stores.dialog.value).toBeNull();
    expect(activity.value[0]).toMatchObject({ error: "failed!", unseen: true });
  });

  it("does not follow the answer to an action before it", () => {
    const first = send(deleteTag);
    const second = send({ kind: "deleteTag", tagName: "v2" });
    const running = stores.dialog.value;

    settle(first, null);
    expect(stores.dialog.value).toBe(running);

    settle(second, null);
    expect(stores.dialog.value).toBeNull();
  });

  it("ignores a second answer, which changes nothing", () => {
    const request = send(deleteTag);
    settle(request, null);
    openRunningDialog("working");
    const running = stores.dialog.value;
    vscodeApi.postMessage.mockClear();

    settle(request, "late");

    expect(posted()).toEqual([]);
    expect(stores.dialog.value).toBe(running);
    expect(activity.value[0]!.error).toBeNull();
  });

  it("shows why when the request cannot be posted", () => {
    vscodeApi.postMessage.mockImplementationOnce(() => {
      throw new Error("could not be cloned");
    });

    send(deleteTag);

    expect(stores.dialog.value).toMatchObject({ kind: "error", reason: "could not be cloned" });
    expect(activity.value[0]).toMatchObject({ error: "could not be cloned" });
  });

  it("stays what a completion handler made of it, which runs before it closes", () => {
    const heard: unknown[] = [];
    startAction(deleteTag, "/r", {
      onComplete: (error) => {
        heard.push(error, stores.dialog.value?.kind, activity.value[0]!.finished);
        openErrorDialog("the next step");
      }
    });

    settle(latest("git.action"), null);

    expect(heard).toEqual([null, "running", expect.any(Number)]);
    expect(stores.dialog.value).toMatchObject({ message: "the next step" });
  });
});

describe("an action without a running dialog", () => {
  it("keeps the dialog shown, and does not reload the graph for a view", () => {
    openRunningDialog("comparing");
    const shown = stores.dialog.value;
    const request = send(view);
    expect(stores.dialog.value).toBe(shown);

    expect(readsAfter(request, null)).toEqual([]);

    expect(stores.dialog.value).toBe(shown);
  });

  it("shows its failure where it was started", () => {
    settle(send(view), "no such file");

    expect(stores.dialog.value).toMatchObject({
      kind: "error",
      message: "unableToRunGitAction",
      reason: "no such file"
    });
    expect(activity.value[0]!.unseen).toBeUndefined();
  });

  it.each<[string, () => void]>([
    ["another dialog opened", () => openRunningDialog("something newer")],
    ["another repository was chosen", () => selectRepo("/other")]
  ])("leaves its failure to Git Activity once %s", (_, leave) => {
    const request = send(view);
    leave();
    const shown = stores.dialog.value;

    settle(request, "no such file");

    expect(stores.dialog.value).toBe(shown);
    expect(activity.value[0]).toMatchObject({ error: "no such file", unseen: true });
  });

  it("leaves its failure to whoever started it with a completion handler", async () => {
    const done = backgroundAction("/r", { kind: "fetch", remote: null });

    settle(latest("git.action"), "offline");

    await expect(done).resolves.toBe("offline");
    expect(stores.dialog.value).toBeNull();
    expect(activity.value[0]).toMatchObject({ error: "offline" });
    expect(activity.value[0]!.unseen).toBeUndefined();
  });
});

describe("the reload after a mutating action", () => {
  it("happens for an action sent to another repository while this one is shown", () => {
    const request = send(submoduleUpdate, "/parent");
    expect(request.params.repo).toBe("/parent");

    expect(readsAfter(request, null)).toEqual(["/r", "/r", "/r"]);
    expect(stores.dialog.value).toBeNull();
  });

  it("is skipped for that action once another repository is shown", () => {
    const request = send(submoduleUpdate, "/parent");
    selectRepo("/other");

    expect(readsAfter(request, null)).toEqual([]);
  });

  it("is skipped for an action in this repository once another is shown", () => {
    const request = send(deleteTag);
    selectRepo("/other");
    const revision = workspaceRevision.value;

    expect(readsAfter(request, "failed!")).toEqual([]);

    // The Workspace pane still lists the repository, which nothing watches any more.
    expect(workspaceRevision.value).toBe(revision + 1);
    // The rest is settled as before: the activity entry finishes, marked as not seen.
    expect(activity.value[0]).toMatchObject({ error: "failed!", unseen: true });
    expect(stores.dialog.value).toBeNull();
  });

  it("happens when that repository is shown again by the time the answer comes", () => {
    const request = send(deleteTag);
    selectRepo("/other");
    selectRepo("/r");
    stores.selectedBranch.value = "main";

    expect(readsAfter(request, null)).toEqual(["/r", "/r", "/r"]);
  });

  it.each<[string, string, RepositoryAction, string]>([
    ["its fetch runs", "/other", { kind: "fetch", remote: null }, "/other"],
    ["its parent updates it", "/parent", submoduleUpdate, "/parent/child"]
  ])("happens for a repository opened while %s", async (_, acted, action, opened) => {
    const done = backgroundAction(acted, action);
    const request = latest("git.action");
    selectRepo(opened);
    stores.selectedBranch.value = "main";

    expect(readsAfter(request, null)).toEqual([opened, opened, opened]);
    await expect(done).resolves.toBeNull();
  });

  it("happens for a submodule opened while an action sent from its parent updates it", () => {
    stores.selectedRepo.value = "/parent";
    const request = send(submoduleUpdate, "/parent");
    selectRepo("/parent/child");
    stores.selectedBranch.value = "main";

    expect(readsAfter(request, null)).toEqual(["/parent/child", "/parent/child", "/parent/child"]);
  });

  it("is skipped for a view of the repository opened meanwhile, which changes nothing", () => {
    const request = send(view, "/other");
    selectRepo("/other");
    stores.selectedBranch.value = "main";
    const revision = workspaceRevision.value;

    expect(readsAfter(request, null)).toEqual([]);
    expect(workspaceRevision.value).toBe(revision);
  });

  it.each([
    ["the repository shown", "/r", "/r"],
    ["a repository inside the one shown", "/r/libs/inner", "/r"],
    ["a repository around the one shown", "/parent", "/parent/module"]
  ])("happens for a background action in %s", async (_, acted, shown) => {
    stores.selectedRepo.value = shown;
    const revision = repositoryRevision.value;
    const done = backgroundAction(acted, { kind: "fetch", remote: null });

    expect(readsAfter(latest("git.action"), "offline")).toEqual([shown, shown, shown]);

    await expect(done).resolves.toBe("offline");
    // Once: a second revision would stop the reads the first began and start them over.
    expect(repositoryRevision.value).toBe(revision + 1);
    expect(stores.dialog.value).toBeNull();
  });

  it("is skipped for a background action in a repository elsewhere", async () => {
    // Fetching every repository of a workspace must not read the graph shown again for each of
    // them: what an unrelated repository fetches is not in it, nor in the panels about the one
    // shown. The panes that list the other repositories still read again.
    const revision = repositoryRevision.value;
    const elsewhereRevision = workspaceRevision.value;
    const elsewhere = ["/elsewhere", "/r-too", "/other/r"].map((repo) => {
      const done = backgroundAction(repo, { kind: "fetch", remote: null });
      return { done, request: latest("git.action") };
    });

    for (const { request } of elsewhere) {
      expect(readsAfter(request, null)).toEqual([]);
    }

    await expect(Promise.all(elsewhere.map(({ done }) => done))).resolves.toEqual([
      null,
      null,
      null
    ]);
    expect(repositoryRevision.value).toBe(revision);
    expect(workspaceRevision.value).toBe(elsewhereRevision + 3);
  });

  it("is skipped for a background action once another repository is shown", async () => {
    const done = backgroundAction("/elsewhere", { kind: "fetch", remote: null });
    const request = latest("git.action");
    selectRepo("/other");

    expect(readsAfter(request, null)).toEqual([]);
    await expect(done).resolves.toBeNull();
  });
});
