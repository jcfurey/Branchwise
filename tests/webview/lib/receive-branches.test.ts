// @vitest-environment jsdom
import { effect } from "@preact/signals";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { BranchList } from "@/backend/types";
import type { GraphPreferences, WebviewConfig } from "@/types";

import { answer, latest, methods, posted } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";

let actions: typeof import("@/webview/lib/actions");
let stores: typeof import("@/webview/lib/stores");

const settings: WebviewConfig = {
  autoCenterCommitDetailsView: false,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  dateFormat: "Relative",
  dateSeparators: true,
  dragAndDrop: true,
  graphColours: [],
  graphStyle: "angular",
  initialLoadCommits: 300,
  issueLinks: [],
  loadMoreCommits: 50,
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

beforeAll(() => {
  Object.defineProperty(window, "l10n", {
    value: new Proxy({}, { get: (_target, key) => String(key) }),
    configurable: true
  });
});

/** A page of its own, with the given setting, showing repository `/r` just selected. */
async function openRepository(showCurrentBranchByDefault = false) {
  vi.resetModules();
  const config = await import("@/webview/lib/webview-config");
  config.initializeWebviewConfig({ ...settings, showCurrentBranchByDefault });
  actions = await import("@/webview/lib/actions");
  stores = await import("@/webview/lib/stores");
  actions.selectRepo("/r");
}

/** Answer the switch with the repository's stored view. */
function storedView(view: Partial<GraphPreferences> & Pick<GraphPreferences, "branchDisplay">) {
  answer(latest("repo.open"), {
    columnWidths: null,
    graphPreferences: {
      focusPaused: false,
      focusDimming: "subtle",
      showRemoteBranches: true,
      ...view
    }
  });
}

/** Answer the newest read of the branches, and return the list it brought. */
function list(branches: Array<string>, head: string | null): BranchList {
  const result = { branches, head };
  answer(latest("git.branches"), result);
  return result;
}

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
});

describe("the branch chosen after a switch", () => {
  it.each<[boolean, GraphPreferences["branchDisplay"], Array<string>, string | null, string]>([
    [false, "filter", ["main", "topic"], "main", "*"],
    [false, "filter", ["topic"], null, "*"],
    [false, "filter", [], null, "*"],
    [false, "focus", ["main", "topic"], "main", "main"],
    [false, "focus", ["topic"], null, "*"],
    [false, "focus", [], null, "*"],
    [false, "ancestors", ["main", "topic"], "main", "main"],
    [true, "filter", ["main", "topic"], "main", "main"],
    [true, "filter", ["topic"], null, "*"],
    [true, "focus", ["main", "topic"], "main", "main"],
    [true, "ancestors", ["main", "topic"], "main", "main"]
  ])(
    "with the current branch shown by default %s, in %s mode, from %j with HEAD %j is %j",
    async (showCurrent, mode, branches, head, chosen) => {
      await openRepository(showCurrent);
      if (mode !== "filter") {
        storedView({ branchDisplay: mode });
      }
      const listed = list(branches, head);

      expect(stores.selectedBranch.value).toBe(chosen);
      expect(stores.branchList.value).toBe(listed.branches);
      expect(stores.headBranch.value).toBe(head);
    }
  );

  it("requests the rows of the current branch, then saves the choice", async () => {
    await openRepository(true);
    const request = latest("git.branches");
    vscodeApi.postMessage.mockClear();

    answer(request, { branches: ["main", "topic"], head: "main" });

    expect(methods()).toEqual(["git.commits", "repo.save"]);
    expect(latest("git.commits").params).toMatchObject({ repo: "/r", branchName: "main" });
  });

  it.each<[string | undefined, string, boolean]>([
    ["topic", "topic", true],
    ["*", "*", false],
    ["", "main", true],
    ["gone", "main", true],
    [undefined, "main", true]
  ])(
    "returns in a focus mode to the saved target %j as %j, paused %s",
    async (saved, chosen, paused) => {
      await openRepository();
      storedView({
        branchDisplay: "focus",
        focusPaused: true,
        focusDimming: "strong",
        ...(saved === undefined ? {} : { focusBranch: saved })
      });

      list(["main", "topic"], "main");

      expect(stores.selectedBranch.value).toBe(chosen);
      expect(stores.focusPaused.value).toBe(paused);
      expect(stores.focusDimming.value).toBe("strong");
    }
  );

  it("ignores a saved focus target in filter mode", async () => {
    await openRepository();
    stores.repoStates.value = {
      "/r": {
        columnWidths: null,
        graphPreferences: {
          branchDisplay: "filter",
          focusBranch: "topic",
          focusPaused: false,
          focusDimming: "subtle",
          showRemoteBranches: true
        }
      }
    };

    list(["main", "topic"], "main");

    expect(stores.selectedBranch.value).toBe("*");
  });
});

describe("a branch chosen earlier", () => {
  it("stays while it is listed, and nothing is requested", async () => {
    await openRepository();
    list(["main", "topic"], "main");
    actions.selectBranch("topic");
    actions.refresh();
    const request = latest("git.branches");
    vscodeApi.postMessage.mockClear();

    answer(request, { branches: ["main", "topic"], head: "main" });

    expect(stores.selectedBranch.value).toBe("topic");
    expect(posted()).toEqual([]);
  });

  it("gives way to every branch in filter mode when it disappears", async () => {
    await openRepository();
    list(["main", "topic"], "main");
    actions.selectBranch("topic");
    actions.refresh();

    list(["main"], "main");

    expect(stores.selectedBranch.value).toBe("*");
  });

  it("gives way to HEAD in a focus mode, not to the saved target", async () => {
    await openRepository();
    list(["main", "topic", "other"], "main");
    stores.repoStates.value = {
      "/r": {
        columnWidths: null,
        graphPreferences: {
          branchDisplay: "focus",
          focusBranch: "other",
          focusPaused: false,
          focusDimming: "subtle",
          showRemoteBranches: true
        }
      }
    };
    stores.branchDisplay.value = "focus";
    stores.selectedBranch.value = "topic";
    actions.refresh();

    list(["main", "other"], "main");

    expect(stores.selectedBranch.value).toBe("main");
  });

  it("follows HEAD after a focused branch disappears", async () => {
    await openRepository();
    list(["main", "topic"], "main");
    actions.focusBranchInGraph("main");
    actions.refresh();

    list(["other"], "other");

    expect(stores.selectedBranch.value).toBe("other");
  });

  it("keeps every branch in a focus mode, and requests nothing", async () => {
    await openRepository();
    list(["main"], "main");
    stores.branchDisplay.value = "focus";
    stores.selectedBranch.value = "*";
    actions.refresh();
    const request = latest("git.branches");
    vscodeApi.postMessage.mockClear();

    answer(request, { branches: ["main"], head: "main" });

    expect(stores.selectedBranch.value).toBe("*");
    expect(posted()).toEqual([]);
  });

  it("falls back to every branch when HEAD is detached in a focus mode", async () => {
    await openRepository();
    stores.branchDisplay.value = "focus";

    list(["topic"], null);

    expect(stores.selectedBranch.value).toBe("*");
  });
});

describe("the stored list", () => {
  it("records HEAD from each accepted answer", async () => {
    await openRepository();
    list(["main"], "main");
    expect(stores.headBranch.value).toBe("main");

    actions.refresh();
    list(["main"], null);
    expect(stores.headBranch.value).toBeNull();
  });

  it("changes in one notification, and is the answer's own array", async () => {
    await openRepository();
    stores.selectedBranch.value = "*";
    let runs = 0;
    const stop = effect(() => {
      void stores.branchList.value;
      void stores.headBranch.value;
      runs += 1;
    });

    const listed = list(["main", "topic"], "main");
    stop();

    expect(runs).toBe(2);
    expect(stores.branchList.value).toBe(listed.branches);
  });
});
