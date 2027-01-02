// @vitest-environment jsdom
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RepositoryState } from "@/backend/types";
import {
  focusBranchInGraph,
  receiveRepoState,
  refresh,
  selectBranch,
  setHiddenBranchPatterns
} from "@/webview/lib/actions";
import { repositoryState } from "@/webview/lib/repository-actions";
import * as stores from "@/webview/lib/stores";
import {
  branchPatternScope,
  countHiddenBranches,
  graphVisibilityKey,
  hiddenBranchCount,
  isBranchHidden,
  patternLike,
  selectionOverridesPatterns,
  visibleBranchList
} from "@/webview/lib/stores/hidden-branches.store";

import { answer, latest, paramsOf, sent } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

const HASH = "a".repeat(40);
const state: RepositoryState = {
  remotes: [{ name: "origin", fetchUrls: [], pushUrls: [] }],
  pushDefault: null,
  branches: ["main", "feature", "bot/one", "bot/two"].map((name) => ({
    name,
    hash: HASH,
    upstream: "",
    ahead: 0,
    behind: 0,
    gone: false,
    date: 0,
    merged: false
  })),
  remoteBranches: [
    { name: "origin/main", hash: HASH },
    { name: "origin/bot/three", hash: HASH },
    { name: "gone/bot/four", hash: HASH }
  ],
  tags: [],
  worktrees: [],
  head: "main",
  operation: null,
  conflicts: [],
  staged: 0
};

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.branchDisplay.value = "filter";
  stores.headBranch.value = "main";
  stores.branchList.value = [
    "main",
    "bot/one",
    "bot/two",
    "feature",
    "remotes/origin/bot/three",
    "remotes/origin/main"
  ];
  stores.repoStates.value = { "/repo": { columnWidths: null } };
  stores.showRemoteBranch.value = true;
  stores.commitList.value = [];
  repositoryState.value = state;
  vi.clearAllMocks();
});

describe("saving patterns", () => {
  it("stores clean patterns, saves them and reloads the graph with them", () => {
    setHiddenBranchPatterns([" bot/* ", "", "bot/*", "wip"]);
    expect(stores.hiddenBranchPatterns.value).toEqual(["bot/*", "wip"]);
    expect(paramsOf("repo.save")).toEqual([
      { repo: "/repo", state: { hiddenBranchPatterns: ["bot/*", "wip"] } }
    ]);
    const { params } = latest("git.commits");
    expect(params).toMatchObject({ hiddenBranchPatterns: ["bot/*", "wip"] });
    expect(params).not.toHaveProperty("shownBranch");
    expect(sent("git.branches")).toEqual([]);
  });

  it("does nothing when the patterns are the same, and clears them with none", () => {
    setHiddenBranchPatterns(["bot/*"]);
    vi.clearAllMocks();
    setHiddenBranchPatterns(["bot/*", " "]);
    expect(vscodeApi.postMessage).not.toHaveBeenCalled();
    setHiddenBranchPatterns([]);
    expect(stores.hiddenBranchPatterns.value).toEqual([]);
    expect(latest("git.commits").params).not.toHaveProperty("hiddenBranchPatterns");
    expect(graphVisibilityKey()).toBe(stores.remoteVisibilityKey());
  });

  it("keeps the request and its key as before while no pattern is set", () => {
    expect(graphVisibilityKey()).toBe(stores.remoteVisibilityKey());
    expect(branchPatternScope()).toEqual({});
  });
});

describe("which branches are hidden", () => {
  beforeEach(() => setHiddenBranchPatterns(["bot/*"]));

  it("leaves matching branches out of the picker, local and remote", () => {
    expect(visibleBranchList.value).toEqual(["main", "feature", "remotes/origin/main"]);
    expect(isBranchHidden("bot/one")).toBe(true);
    expect(isBranchHidden("remotes/origin/bot/three")).toBe(true);
    // A remote's name is never matched against the pattern.
    expect(isBranchHidden("remotes/origin/main")).toBe(false);
  });

  it("keeps the checked-out branch and the chosen one", () => {
    setHiddenBranchPatterns(["bot/*", "main"]);
    stores.selectedBranch.value = "bot/two";
    expect(visibleBranchList.value).toEqual(["main", "bot/two", "feature"]);
    expect(isBranchHidden("main")).toBe(false);
    expect(isBranchHidden("bot/two")).toBe(false);
    expect(selectionOverridesPatterns.value).toBe(true);
    stores.selectedBranch.value = "main";
    expect(selectionOverridesPatterns.value).toBe(false);
  });

  it("counts the listed branches hidden, with remotes shown or not", () => {
    // bot/one, bot/two, origin/bot/three, and gone/bot/four of a remote no longer configured.
    expect(hiddenBranchCount.value).toBe(4);
    stores.selectedBranch.value = "remotes/origin/bot/three";
    expect(hiddenBranchCount.value).toBe(3);
    stores.showRemoteBranch.value = false;
    expect(hiddenBranchCount.value).toBe(2);
    expect(countHiddenBranches(null)).toBe(0);
  });

  it("does not count branches of a hidden remote", () => {
    stores.repoStates.value = {
      "/repo": { columnWidths: null, hiddenRemotes: ["origin"], hiddenBranchPatterns: ["bot/*"] }
    };
    expect(hiddenBranchCount.value).toBe(3);
  });
});

describe("a chosen branch that a pattern matches", () => {
  beforeEach(() => {
    setHiddenBranchPatterns(["bot/*"]);
    stores.branchDisplay.value = "focus";
    stores.selectedBranch.value = "main";
    vi.clearAllMocks();
  });

  it("is named to the graph while focused, and dropped again when the focus moves on", () => {
    focusBranchInGraph("bot/one");
    expect(latest("git.commits").params).toMatchObject({
      branchName: "",
      hiddenBranchPatterns: ["bot/*"],
      shownBranch: "bot/one"
    });
    vi.clearAllMocks();
    focusBranchInGraph("feature");
    expect(latest("git.commits").params).not.toHaveProperty("shownBranch");
    expect(stores.hiddenBranchPatterns.value).toEqual(["bot/*"]);
  });

  it("asks nothing more when the focus moves between visible branches", () => {
    focusBranchInGraph("feature");
    expect(sent("git.commits")).toEqual([]);
  });

  it("refuses rows for the earlier choice and takes those for the current one", () => {
    const page = { commits: [], moreCommitsAvailable: false, uncommittedChanges: 0 };
    refresh();
    const earlier = latest("git.commits");
    selectBranch("remotes/origin/bot/three");
    const current = latest("git.commits");
    expect(current.params.shownBranch).toBe("remotes/origin/bot/three");
    answer(earlier, { ...page, head: "old" });
    expect(stores.commitHead.value).not.toBe("old");
    answer(current, { ...page, head: "new" });
    expect(stores.commitHead.value).toBe("new");

    // Rows that were asked for before a choice that asks for none of its own.
    refresh();
    stores.selectedBranch.value = "main";
    answer(latest("git.commits"), { ...page, head: "old" });
    expect(stores.commitHead.value).toBe("new");
  });
});

describe("patterns saved earlier", () => {
  it("apply when the stored record arrives, reloading the graph", () => {
    stores.repoStates.value = {};
    receiveRepoState("/repo", { columnWidths: null, hiddenBranchPatterns: ["bot/*"] });
    expect(stores.hiddenBranchPatterns.value).toEqual(["bot/*"]);
    expect(latest("git.commits").params.hiddenBranchPatterns).toEqual(["bot/*"]);
  });

  it("give way to patterns the page set since", () => {
    setHiddenBranchPatterns(["wip"]);
    vi.clearAllMocks();
    receiveRepoState("/repo", { columnWidths: null, hiddenBranchPatterns: ["bot/*"] });
    expect(stores.hiddenBranchPatterns.value).toEqual(["wip"]);
    expect(sent("git.commits")).toEqual([]);
  });
});

describe("patternLike", () => {
  it("offers the first segment of a local or remote branch's own name", () => {
    expect(patternLike({ type: "head", name: "dependabot/npm/foo", hash: HASH })).toBe(
      "dependabot/*"
    );
    expect(patternLike({ type: "remote", name: "origin/dependabot/npm/foo", hash: HASH })).toBe(
      "dependabot/*"
    );
    expect(patternLike({ type: "remote", name: "origin/main", hash: HASH })).toBe("main");
  });
});
