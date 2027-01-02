// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { RemoteSettings } from "@/backend/types";
import { closeDialog, openErrorDialog } from "@/webview/lib/dialogs";
import { refMenu } from "@/webview/lib/menus";
import { openRemoteAction } from "@/webview/lib/remote-actions";
import { dialog, selectedRepo } from "@/webview/lib/stores";

import {
  actions,
  answer,
  isCancelled,
  latest,
  latestQuery,
  methods,
  paramsOf,
  posted,
  refuse,
  sent,
  settle
} from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

beforeAll(setupWebviewTest);

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  selectedRepo.value = "/repo";
  dialog.value = null;
});

/** Answer a read of the remotes: the latest, unless `request` is another. */
function respond(settings: Partial<RemoteSettings> = {}, request = latest("git.remotes")) {
  answer(request, {
    remotes: ["origin", "upstream"],
    upstream: null,
    pushRemote: null,
    ...settings
  });
}

/** The form on screen. Anything else there fails the test. */
function shownForm() {
  const form = dialog.value;
  if (form?.kind !== "form") {
    throw new Error("Expected a form");
  }
  return form;
}

function prepare(action: "push" | "pull" | "fetch", settings: Partial<RemoteSettings> = {}) {
  openRemoteAction(action, "feature/navigation");
  respond(settings);
  return shownForm();
}

/** Fetch every remote, through the dialog, and return the request. */
function fetchAll() {
  prepare("fetch").onSubmit(["", false]);
  return latest("git.action");
}

describe("remote action dialogs", () => {
  it("opens a review before publishing the clicked branch", () => {
    const form = prepare("push");
    expect(form.inputs.map((input) => input.value)).toEqual([
      "origin",
      "feature/navigation",
      true,
      false
    ]);
    vscodeApi.postMessage.mockClear();
    form.onSubmit(["upstream", "review/navigation", true, false]);
    expect(dialog.value).toMatchObject({ kind: "content", message: "syncPreview" });
    expect(posted()).toEqual([]);
  });

  it("uses an existing upstream name and preserves tracking by default", () => {
    const form = prepare("push", {
      upstream: { remote: "upstream", branchName: "release/stable" },
      pushRemote: "upstream"
    });
    expect(form.inputs.map((input) => input.value)).toEqual([
      "upstream",
      "release/stable",
      false,
      false
    ]);
  });

  it("uses the local branch name when pushing to a different default remote", () => {
    const form = prepare("push", {
      upstream: { remote: "upstream", branchName: "release/stable" },
      pushRemote: "origin"
    });
    expect(form.inputs.map((input) => input.value)).toEqual([
      "origin",
      "feature/navigation",
      false,
      false
    ]);
  });

  it("fetches the chosen upstream before offering a pull preview", () => {
    const form = prepare("pull", {
      upstream: { remote: "upstream", branchName: "release/stable" }
    });
    expect(form.inputs.map((input) => input.value)).toEqual(["upstream", "release/stable"]);
    form.onSubmit(["upstream", "release/stable"]);
    const fetch = { repo: "/repo", action: { kind: "fetch", remote: "upstream" } };
    expect(actions()).toEqual([fetch]);
    settle(latest("git.action"), null);
    expect(dialog.value).toMatchObject({ kind: "content", message: "syncPreview" });
    // The pull itself waits for the review.
    expect(actions()).toEqual([fetch]);
  });

  it("offers fetch for all remotes with explicit pruning", () => {
    const form = prepare("fetch");
    expect(form.inputs.map((input) => input.value)).toEqual(["", false]);
    form.onSubmit(["", true]);
    expect(actions()).toEqual([
      { repo: "/repo", action: { kind: "fetchRemote", remote: null, prune: true } }
    ]);
  });

  it("identifies a remote containing slashes when fetching from a remote branch menu", () => {
    openRemoteAction("fetch", "", "team/origin/feature/navigation");
    respond({ remotes: ["team", "team/origin"] });
    expect(shownForm().inputs[0]?.value).toBe("team/origin");
  });

  it("does not submit an action to a different repository after an SCM switch", () => {
    const form = prepare("push");
    selectedRepo.value = "/another-repo";
    vscodeApi.postMessage.mockClear();
    form.onSubmit(["origin", "feature/navigation", true]);
    expect(posted()).toEqual([]);
    expect(dialog.value).toBeNull();
  });

  it.each<[string, () => void]>([
    ["another dialog opens", () => openErrorDialog("new dialog")],
    ["its dialog was hidden", closeDialog]
  ])("ignores late discovery results after %s", (_, leave) => {
    openRemoteAction("push", "main");
    leave();
    const current = dialog.value;
    respond();
    expect(dialog.value).toBe(current);
  });

  it("closes its loading dialog when the answer finds another repository shown", () => {
    openRemoteAction("push", "main");
    selectedRepo.value = "/another-repo";
    respond();
    expect(dialog.value).toBeNull();
  });

  it("takes the answer to the newest discovery only, and has the host stop the older", () => {
    openRemoteAction("push", "main");
    const older = latest("git.remotes");
    openRemoteAction("fetch");
    expect(sent("git.remotes").map(isCancelled)).toEqual([true, false]);
    const loading = dialog.value;

    respond({}, older);
    expect(dialog.value).toBe(loading);

    respond();
    expect(shownForm().message).toBe("dialogFetchTitle");
  });

  it("asks for the branch's upstream only where the dialog offers one", () => {
    openRemoteAction("push", "main");
    openRemoteAction("pull", "topic");
    openRemoteAction("fetch", "main");
    expect(paramsOf("git.remotes")).toEqual([
      { repo: "/repo", branchName: "main" },
      { repo: "/repo", branchName: "topic" },
      { repo: "/repo", branchName: null }
    ]);
  });

  it("does nothing without a repository", () => {
    selectedRepo.value = undefined;
    openRemoteAction("push", "main");
    expect(methods()).toEqual([]);
    expect(dialog.value).toBeNull();
  });

  it("does not let a late action result replace another repository's dialog", () => {
    const request = fetchAll();
    selectedRepo.value = "/another-repo";
    openErrorDialog("new dialog");
    const current = dialog.value;
    settle(request, "push rejected");
    expect(dialog.value).toBe(current);
  });

  it("does not let an older result close a newer action in the same repository", () => {
    const first = fetchAll();
    closeDialog();
    fetchAll();
    const current = dialog.value;
    expect(current?.kind).toBe("running");
    settle(first, null);
    expect(dialog.value).toBe(current);
  });

  it("explains when a repository has no remotes", () => {
    openRemoteAction("push", "main");
    respond({ remotes: [] });
    expect(dialog.value).toMatchObject({ kind: "error", message: "noRemotesConfigured" });
  });

  it("shows why the remotes could not be read", () => {
    openRemoteAction("push", "main");
    refuse(latest("git.remotes"), "not a repository");
    expect(dialog.value).toMatchObject({
      kind: "error",
      message: "unableToLoadRemotes",
      reason: "not a repository"
    });
  });

  it("offers push on every local branch and pull on the checked-out branch", () => {
    const branch = { type: "head" as const, name: "main", hash: "commit" };
    const inactive = refMenu(branch, false)
      .filter((entry) => entry !== null)
      .map((entry) => entry.title);
    const active = refMenu(branch, true)
      .filter((entry) => entry !== null)
      .map((entry) => entry.title);
    expect(inactive).toContain("pushBranch…");
    expect(inactive).not.toContain("pullBranch…");
    expect(active).toContain("pushBranch…");
    expect(active).toContain("pullBranch…");
  });

  describe("remote-tracking refs", () => {
    function open(action: "branchDelete" | "checkout", ref: string, remotes: string[]) {
      openRemoteAction(action, "", ref);
      const request = latest("git.remotes");
      vscodeApi.postMessage.mockClear();
      respond({ remotes }, request);
    }

    it.each([
      ["a plain", "upstream/topic"],
      ["a slash-containing", "team/mirror/topic"]
    ])("explains deleting a ref of %s removed remote instead of using another", (_, ref) => {
      open("branchDelete", ref, ["origin"]);
      expect(dialog.value).toMatchObject({
        kind: "error",
        message: "remoteNotConfigured"
      });
      expect(posted()).toEqual([]);
    });

    it.each([
      ["origin/topic", ["origin"], "origin"],
      ["team/mirror/topic", ["origin", "team", "team/mirror"], "team/mirror"]
    ])("deletes %s from its own remote", (ref, remotes, remote) => {
      open("branchDelete", ref, remotes);
      const picker = shownForm();
      expect(picker.inputs[0]?.value).toBe(remote);
      picker.onSubmit([remote]);
      const lease = latestQuery("lease");
      expect(lease.params.query).toEqual({ kind: "lease", remote, branch: "topic" });
      const expectedRemoteHash = "a".repeat(40);
      answer(lease, { kind: "lease", hash: expectedRemoteHash });
      shownForm().onSubmit([]);
      expect(actions().map(({ action }) => action)).toEqual([
        { kind: "deleteRemoteRef", remote, name: "topic", refType: "branch", expectedRemoteHash }
      ]);
    });

    it.each([
      ["upstream/topic", ["origin"], "topic", false],
      ["team/mirror/topic", ["origin"], "mirror/topic", false],
      ["team/mirror/topic", [], "mirror/topic", false],
      ["team/mirror/topic", ["team/mirror"], "topic", true]
    ])("suggests the local name of %s with remotes %j", (ref, remotes, suggestion, fetch) => {
      open("checkout", ref, remotes);
      expect(shownForm().inputs.map((input) => input.value)).toEqual([suggestion, fetch]);
    });
  });
});
