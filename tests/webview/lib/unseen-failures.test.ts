// @vitest-environment jsdom

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { latest, settle } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

let repositoryActions: typeof import("@/webview/lib/repository-actions");
let dialogs: typeof import("@/webview/lib/dialogs");
let stores: typeof import("@/webview/lib/stores");
let activity: typeof import("@/webview/lib/activity");
let view: typeof import("@/webview/components/history/ActivityView");
let Dialog: typeof import("@/webview/components/ui/Dialog").Dialog;
let container: HTMLDivElement;

beforeAll(async () => {
  setupWebviewTest();
  repositoryActions = await import("@/webview/lib/repository-actions");
  dialogs = await import("@/webview/lib/dialogs");
  stores = await import("@/webview/lib/stores");
  activity = await import("@/webview/lib/activity");
  view = await import("@/webview/components/history/ActivityView");
  Dialog = (await import("@/webview/components/ui/Dialog")).Dialog;
});

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  activity.activity.value = [];
  stores.dialog.value = null;
  stores.selectedRepo.value = "/repo";
  container = document.createElement("div");
  document.body.append(container);
  act(() => render(h("div", null, h(view.ActivityIndicator, null), h(Dialog, null)), container));
});
afterEach(() => {
  act(() => {
    stores.dialog.value = null;
    render(null, container);
  });
  container.remove();
});

function fetch() {
  act(() =>
    repositoryActions.startAction({ kind: "fetchRemote", remote: "origin", prune: false }, "/repo")
  );
}

function fail() {
  act(() => settle(latest("git.action"), "timeout"));
}

const cue = () => container.querySelector("[data-unseen-failures]");

describe("failures no dialog showed", () => {
  it("stay visible after the running dialog was hidden", () => {
    fetch();
    act(() => dialogs.closeDialog());
    fail();
    expect(stores.dialog.value).toBeNull();
    expect(cue()?.textContent).toBe("unseenFailures");
    act(() => (cue() as HTMLButtonElement).click());
    expect(stores.dialog.value).toMatchObject({ kind: "content", message: "operationActivity" });
    expect(cue()).toBeNull();
  });

  it("stay visible after switching repositories", () => {
    fetch();
    act(() => {
      stores.selectedRepo.value = "/other";
    });
    fail();
    expect(stores.dialog.value).toBeNull();
    expect(cue()).not.toBeNull();
  });

  it("do not replace a newer dialog", () => {
    fetch();
    act(() => dialogs.openErrorDialog("newer"));
    const newer = stores.dialog.value;
    fail();
    expect(stores.dialog.value).toBe(newer);
    expect(cue()).not.toBeNull();
  });

  it("are not reported twice when the dialog showed them", () => {
    fetch();
    fail();
    expect(stores.dialog.value).toMatchObject({ kind: "error", reason: "timeout" });
    expect(cue()).toBeNull();
  });
});

it("keeps a dialog open when the second click of the opening double-click hits the backdrop", () => {
  act(() => dialogs.openErrorDialog("opened by a double-click"));
  const backdrop = container.querySelector(".fixed.inset-0") as HTMLElement;
  act(() => {
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 2 }));
  });
  expect(stores.dialog.value).not.toBeNull();
  act(() => {
    backdrop.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  expect(stores.dialog.value).toBeNull();
});
