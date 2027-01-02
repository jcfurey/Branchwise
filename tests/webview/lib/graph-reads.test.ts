// @vitest-environment jsdom
// Which answers the graph takes: only that of its latest read of each kind, and only while it still
// shows what the read was made for.
import { effect } from "@preact/signals";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CommitPage, GitCommitDetails } from "@/backend/types";
import {
  closeCommitDetails,
  loadMoreCommits,
  refresh,
  selectBranch,
  selectRepo,
  setBranchDisplay,
  setHiddenBranchPatterns,
  setRemoteVisible,
  setShowRemoteBranch,
  toggleCommitDetails
} from "@/webview/lib/actions";
import * as stores from "@/webview/lib/stores";

import { answer, isCancelled, latest, refuse, type Sent } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

beforeAll(setupWebviewTest);

beforeEach(() => {
  stores.selectedRepo.value = "/repo";
  stores.selectedBranch.value = "*";
  stores.branchDisplay.value = "filter";
  stores.branchList.value = ["main"];
  stores.headBranch.value = "main";
  stores.repoStates.value = {};
  stores.showRemoteBranch.value = true;
  stores.commitList.value = [];
  stores.commitHead.value = null;
  stores.maxCommits.value = 300;
  stores.expandedCommit.value = null;
  stores.commitDetails.value = null;
  stores.graphErrors.value = {};
  stores.contextMenu.value = null;
  stores.dialog.value = null;
  vscodeApi.postMessage.mockClear();
});

function page(...hashes: string[]): CommitPage {
  return {
    commits: hashes.map((hash) => ({
      hash,
      parentHashes: [],
      refs: [],
      author: "Author",
      email: "author@example.test",
      date: 0,
      message: hash
    })),
    head: hashes[0] ?? null,
    moreCommitsAvailable: true,
    uncommittedChanges: 0
  };
}

function branches(...names: string[]) {
  return { branches: names, head: names[0] ?? null };
}

function details(hash: string, body = "Subject\n\nBody"): { commitDetails: GitCommitDetails } {
  return {
    commitDetails: {
      hash,
      parents: ["p".repeat(40)],
      author: "Author",
      email: "author@example.test",
      date: 1_650_000_000,
      committer: "Author",
      body,
      fileChanges: []
    }
  };
}

/** Open a row's details, and return the read that its answer must settle. */
function open(hash: string) {
  toggleCommitDetails(hash);
  return latest("git.commitDetails");
}

describe("a newer read", () => {
  it.each(["load more", "refresh"])("an older answer cannot undo a newer %s", (action) => {
    refresh();
    const previous = latest("git.commits");
    (action === "load more" ? loadMoreCommits : refresh)();
    const current = latest("git.commits");
    expect(current.id).not.toBe(previous.id);
    expect(current.params.maxCommits).toBe(action === "load more" ? 400 : 300);
    answer(current, page("new", "loaded"));
    const rows = stores.commitList.value;
    answer(previous, { ...page("old"), moreCommitsAvailable: false });
    expect(stores.commitList.value).toBe(rows);
    expect(stores.commitHead.value).toBe("new");
    expect(stores.moreCommitsAvailable.value).toBe(true);
  });

  it("has the host stop the older one of its kind, and no other", () => {
    refresh();
    const reads = [latest("git.branches"), latest("git.commits"), open("abc")];

    loadMoreCommits();
    expect(reads.map(isCancelled)).toEqual([false, true, false]);

    refresh();
    expect(reads.map(isCancelled)).toEqual([true, true, false]);
    expect(isCancelled(latest("git.branches"))).toBe(false);
    expect(isCancelled(latest("git.commits"))).toBe(false);
  });

  it("has nothing to stop once the older one was answered", () => {
    refresh();
    const reads = [latest("git.branches"), latest("git.commits")];
    answer(latest("git.branches"), branches("main"));
    refuse(latest("git.commits"), "no rows");

    refresh();

    expect(reads.map(isCancelled)).toEqual([false, false]);
  });

  it("ignores older branch lists even when repository and visibility match", () => {
    refresh();
    const previous = latest("git.branches");
    refresh();
    answer(latest("git.branches"), branches("main", "new"));
    answer(previous, branches("deleted"));
    expect(stores.branchList.value).toEqual(["main", "new"]);
    expect(stores.headBranch.value).toBe("main");
  });

  it("rejects old answers after visibility changes away and back", () => {
    refresh();
    const previous = latest("git.commits");
    setRemoteVisible("origin", false);
    setRemoteVisible("origin", true);
    const current = latest("git.commits");
    expect(current.params).toEqual(previous.params);
    answer(previous, page("old"));
    expect(stores.commitList.value).toEqual([]);
    answer(current, page("current"));
    expect(stores.commitHead.value).toBe("current");
  });
});

describe("choosing another repository", () => {
  it("has the host stop every read of the graph", () => {
    refresh();
    const reads = [latest("git.branches"), latest("git.commits"), open("abc")];
    expect(reads.map(isCancelled)).toEqual([false, false, false]);

    selectRepo("/other");

    expect(reads.map(isCancelled)).toEqual([true, true, true]);
    expect(isCancelled(latest("git.branches"))).toBe(false);
  });

  it("rejects previous visits' answers after switching repositories and back", () => {
    refresh();
    const previousBranches = latest("git.branches");
    const previousCommits = latest("git.commits");
    selectRepo("/other");
    selectRepo("/repo");
    answer(previousBranches, branches("outdated"));
    answer(previousCommits, page("outdated"));
    expect(stores.branchList.value).toBeUndefined();
    expect(stores.commitList.value).toBeUndefined();
    answer(latest("git.branches"), branches("main"));
    answer(latest("git.commits"), page("current"));
    answer(previousCommits, page("outdated"));
    expect(stores.branchList.value).toEqual(["main"]);
    expect(stores.commitHead.value).toBe("current");
  });

  it("ignores what an earlier repository failed with", () => {
    refresh();
    const reads = [latest("git.branches"), latest("git.commits"), open("abc")];
    selectRepo("/other");

    for (const read of reads) {
      refuse(read, "gone");
    }

    expect(stores.graphErrors.value).toEqual({});
    expect(stores.dialog.value).toBeNull();
  });
});

describe("an answer for what is no longer shown", () => {
  // Each of these changes a choice as the page's own actions do, which read again with it.
  it.each([
    ["branch", () => selectBranch("topic")],
    ["filter", () => setBranchDisplay("focus")],
    ["switch of remote branches", () => setShowRemoteBranch(false)],
    ["remote", () => setRemoteVisible("origin", false)],
    ["hidden branches", () => setHiddenBranchPatterns(["wip/*"])]
  ])("gives way to the newer read when the %s changes", (_, change) => {
    stores.selectedBranch.value = "main";
    refresh();
    const previous = latest("git.commits");

    change();

    const current = latest("git.commits");
    expect(current.params).not.toEqual(previous.params);
    expect(isCancelled(previous)).toBe(true);
    const shown = stores.commitList.value;
    answer(previous, page("outdated"));
    expect(stores.commitList.value).toBe(shown);
    answer(current, page("current"));
    expect(stores.commitHead.value).toBe("current");
  });

  // Here the choice changes without a new read, so that only the answer itself can be refused.
  it.each([
    ["branch", () => (stores.selectedBranch.value = "main")],
    ["switch of remote branches", () => (stores.showRemoteBranch.value = false)],
    [
      "choice of remotes",
      () => (stores.repoStates.value = { "/repo": { columnWidths: null, hiddenRemotes: ["up"] } })
    ],
    [
      "choice of hidden branches",
      () =>
        (stores.repoStates.value = {
          "/repo": { columnWidths: null, hiddenBranchPatterns: ["wip/*"] }
        })
    ],
    ["repository", () => (stores.selectedRepo.value = "/other")],
    ["repository, as the list came back empty,", () => (stores.selectedRepo.value = undefined)]
  ])("is refused when its %s changed since", (_, change) => {
    refresh();
    const shown = stores.commitList.value;
    change();

    answer(latest("git.commits"), page("outdated"));

    expect(stores.commitList.value).toBe(shown);
    expect(stores.commitHead.value).toBeNull();
  });

  it.each([
    ["switch of remote branches", () => (stores.showRemoteBranch.value = false)],
    [
      "choice of remotes",
      () => (stores.repoStates.value = { "/repo": { columnWidths: null, hiddenRemotes: ["up"] } })
    ],
    ["repository", () => (stores.selectedRepo.value = undefined)]
  ])("is refused as a branch list too when the %s changed since", (_, change) => {
    refresh();
    change();

    answer(latest("git.branches"), branches("outdated"));

    expect(stores.branchList.value).toEqual(["main"]);
    expect(stores.headBranch.value).toBe("main");
    expect(stores.selectedBranch.value).toBe("*");
  });

  it("does not choose a branch for a repository no longer selected", () => {
    selectRepo("/new");
    stores.selectedRepo.value = undefined;

    answer(latest("git.branches"), branches("main"));

    expect(stores.branchList.value).toBeUndefined();
    expect(stores.selectedBranch.value).toBeUndefined();
  });

  it("is followed by another once its repository is selected again", () => {
    refresh();
    stores.selectedRepo.value = undefined;
    answer(latest("git.commits"), page("outdated"));

    selectRepo("/repo");
    answer(latest("git.branches"), branches("main"));
    answer(latest("git.commits"), page("current"));

    expect(stores.commitHead.value).toBe("current");
  });
});

describe("a read that fails", () => {
  it("keeps what is shown, and says why until the next read", () => {
    const rows = stores.commitList.value;
    refresh();
    refuse(latest("git.branches"), "no branches");
    refuse(latest("git.commits"), "no rows");
    expect(stores.graphErrors.value).toEqual({ branches: "no branches", commits: "no rows" });
    expect(stores.branchList.value).toEqual(["main"]);
    expect(stores.commitList.value).toBe(rows);
    expect(stores.dialog.value).toBeNull();

    loadMoreCommits();
    expect(stores.graphErrors.value).toEqual({ branches: "no branches" });
    refresh();
    expect(stores.graphErrors.value).toEqual({});
  });

  it("is ignored once a newer one of its kind was sent", () => {
    refresh();
    const reads = [latest("git.branches"), latest("git.commits")];
    refresh();

    for (const read of reads) {
      refuse(read, "Stopped.", "cancelled");
    }

    expect(stores.graphErrors.value).toEqual({});
  });

  it("is reported when its message could not be posted, without holding up the others", () => {
    vscodeApi.postMessage.mockImplementation((message: { method?: string }) => {
      if (message.method === "git.branches") {
        throw new Error("post failed");
      }
    });

    refresh();
    vscodeApi.postMessage.mockImplementation(() => {});

    expect(stores.graphErrors.value).toEqual({ branches: "post failed" });
    answer(latest("git.commits"), page("current"));
    expect(stores.commitHead.value).toBe("current");
  });
});

describe("commit details", () => {
  it("show the answer's own object, in one notification, leaving the dialog alone", () => {
    const request = open("abc");
    const result = details("abc");
    let runs = 0;
    const stop = effect(() => {
      void stores.commitDetails.value;
      void stores.expandedCommit.value;
      runs += 1;
    });

    answer(request, result);
    stop();

    expect(stores.commitDetails.value).toBe(result.commitDetails);
    expect(runs).toBe(2);
    expect(stores.dialog.value).toBeNull();
  });

  it("show the answer to the row's read even when it names the commit differently", () => {
    const request = open("abc");
    const result = details("abcdef");

    answer(request, result);

    expect(stores.commitDetails.value).toBe(result.commitDetails);
    expect(stores.expandedCommit.value).toBe("abc");
    expect(stores.dialog.value).toBeNull();
  });

  it.each([
    ["there are none, without a reason", null],
    ["they could not be read, with the reason", "bad object"]
  ])("close and report when %s", (_, reason) => {
    const request = open("abc");
    stores.contextMenu.value = { x: 3, y: 4, entries: [], source: "row:abc" };

    if (reason === null) {
      answer(request, { commitDetails: null });
    } else {
      refuse(request, reason);
    }

    expect(stores.expandedCommit.value).toBeNull();
    expect(stores.commitDetails.value).toBeNull();
    expect(stores.contextMenu.value).toBeNull();
    expect(stores.dialog.value).toEqual({
      kind: "error",
      message: "unableToLoadCommitDetails",
      reason,
      token: expect.any(Number)
    });
  });

  it("ignore an answer or an error for a row left for another", () => {
    const answered = open("first");
    const failed = open("second");
    const current = open("third");
    expect([answered, failed, current].map(isCancelled)).toEqual([true, true, false]);

    answer(answered, details("first"));
    refuse(failed, "outdated");

    expect(stores.expandedCommit.value).toBe("third");
    expect(stores.commitDetails.value).toBeNull();
    expect(stores.dialog.value).toBeNull();
    answer(current, details("third", "current details"));
    expect(stores.commitDetails.value?.body).toBe("current details");
  });

  it("ignore the read of closed details, and an earlier one of the same commit", () => {
    const closed = open("same");
    closeCommitDetails();
    expect(isCancelled(closed)).toBe(true);
    answer(closed, { commitDetails: null });
    expect(stores.dialog.value).toBeNull();

    const current = open("same");
    answer(closed, details("same", "outdated"));
    expect(stores.commitDetails.value).toBeNull();
    answer(current, details("same", "current"));
    expect(stores.commitDetails.value?.body).toBe("current");
  });

  it("ignore another repository's answer for the same hash, and report their own error", () => {
    const earlier = open("shared-hash");
    selectRepo("/other");
    const current = open("shared-hash");

    answer(earlier, details("shared-hash", "wrong repository"));
    expect(stores.commitDetails.value).toBeNull();
    expect(stores.expandedCommit.value).toBe("shared-hash");

    answer(current, { commitDetails: null });
    expect(stores.expandedCommit.value).toBeNull();
    expect(stores.dialog.value).toMatchObject({
      kind: "error",
      message: "unableToLoadCommitDetails"
    });
  });

  it("take an answer once", () => {
    const request = open("abc");
    const first = details("abc");
    answer(request, first);
    answer(request, { commitDetails: null });

    expect(stores.commitDetails.value).toBe(first.commitDetails);
    expect(stores.dialog.value).toBeNull();
  });
});

it("takes an answer that comes while the read is being posted", () => {
  vscodeApi.postMessage.mockImplementation((message: Sent) => {
    if (message.method === "git.commits") {
      answer(message as Sent<"git.commits">, page("prompt"));
    }
  });
  refresh();
  vscodeApi.postMessage.mockImplementation(() => {});
  expect(stores.commitHead.value).toBe("prompt");
  const prompt = latest("git.commits");

  refresh();

  // That read was over, so there was nothing to stop.
  expect(isCancelled(prompt)).toBe(false);
  answer(latest("git.commits"), page("next"));
  expect(stores.commitHead.value).toBe("next");
});
