// @vitest-environment jsdom
import { effect } from "@preact/signals";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { CommitPage, GitCommitDetails, GitCommitNode } from "@/backend/types";
import { refresh, toggleCommitDetails } from "@/webview/lib/actions";
import * as stores from "@/webview/lib/stores";

import { answer, isCancelled, latest } from "@tests/webview/protocol";
import { setupWebviewTest } from "@tests/webview/test-utils";

beforeAll(setupWebviewTest);

beforeEach(() => {
  stores.selectedRepo.value = "/r";
  stores.selectedBranch.value = "main";
  stores.branchDisplay.value = "filter";
  stores.showRemoteBranch.value = true;
  stores.repoStates.value = {};
  stores.commitList.value = undefined;
  stores.commitHead.value = null;
  stores.moreCommitsAvailable.value = false;
  stores.uncommittedChanges.value = 0;
  stores.expandedCommit.value = null;
  stores.commitDetails.value = null;
});

const node = (hash: string): GitCommitNode => ({
  hash,
  parentHashes: [],
  author: "Grace",
  email: "grace@example.test",
  date: 1_600_000_000,
  message: `row ${hash}`,
  refs: []
});

function pageOf(hashes: Array<string>): CommitPage {
  return {
    commits: hashes.map(node),
    head: hashes.find((hash) => hash !== "*") ?? null,
    moreCommitsAvailable: true,
    uncommittedChanges: hashes[0] === "*" ? 2 : 0
  };
}

/** Read the rows again, and answer with `page`. */
function load(page: CommitPage) {
  refresh();
  answer(latest("git.commits"), page);
}

const detailsOf = (hash: string): GitCommitDetails => ({
  hash,
  parents: [],
  author: "Grace",
  email: "grace@example.test",
  date: 1_600_000_000,
  committer: "Grace",
  body: `about ${hash}`,
  fileChanges: []
});

describe("an accepted page", () => {
  it("replaces the rows and what came with them", () => {
    const page = pageOf(["*", "c1", "c2"]);
    load(page);

    expect(stores.commitList.value).toBe(page.commits);
    expect(stores.commitHead.value).toBe("c1");
    expect(stores.moreCommitsAvailable.value).toBe(true);
    expect(stores.uncommittedChanges.value).toBe(2);
  });

  it("is taken once", () => {
    const page = pageOf(["c1"]);
    load(page);
    answer(latest("git.commits"), pageOf(["c9"]));
    expect(stores.commitList.value).toBe(page.commits);
  });

  it("changes everything in one notification, closing details whose row is gone", () => {
    toggleCommitDetails("gone");
    let runs = 0;
    const stop = effect(() => {
      void stores.commitList.value;
      void stores.commitHead.value;
      void stores.moreCommitsAvailable.value;
      void stores.uncommittedChanges.value;
      void stores.expandedCommit.value;
      void stores.commitDetails.value;
      runs += 1;
    });
    const page = pageOf(["*", "c1"]);

    load(page);
    stop();

    expect(runs).toBe(2);
    expect(stores.commitList.value).toBe(page.commits);
    expect(stores.expandedCommit.value).toBeNull();
  });
});

describe("a reload that brings the rows already shown", () => {
  /** How often anything that reads the rows would be redrawn while `run` runs. */
  function redraws(run: () => void) {
    let runs = -1;
    const stop = effect(() => {
      void stores.commitList.value;
      runs += 1;
    });
    run();
    stop();
    return runs;
  }

  it("keeps the list itself, so nothing drawn from it is redrawn", () => {
    load(pageOf(["c2", "c1"]));
    const shown = stores.commitList.value;
    expect(redraws(() => load(pageOf(["c2", "c1"])))).toBe(0);
    expect(stores.commitList.value).toBe(shown);
  });

  it("keeps the objects of the rows that did not change", () => {
    load(pageOf(["c2", "c1"]));
    const [c2, c1] = stores.commitList.value!;
    expect(redraws(() => load(pageOf(["c3", "c2", "c1"])))).toBe(1);
    expect(stores.commitList.value!.map((row) => row.hash)).toEqual(["c3", "c2", "c1"]);
    expect(stores.commitList.value![1]).toBe(c2);
    expect(stores.commitList.value![2]).toBe(c1);
  });

  it("does not take the moment the uncommitted changes were read for a change", () => {
    const first = pageOf(["*", "c1"]);
    load(first);
    const shown = stores.commitList.value;
    const later = pageOf(["*", "c1"]);
    later.commits[0] = { ...later.commits[0]!, date: later.commits[0]!.date + 60 };
    expect(redraws(() => load(later))).toBe(0);
    expect(stores.commitList.value).toBe(shown);

    // A commit's own date is part of the commit.
    const redated = pageOf(["*", "c1"]);
    redated.commits[1] = { ...redated.commits[1]!, date: redated.commits[1]!.date + 60 };
    expect(redraws(() => load(redated))).toBe(1);
  });
});

describe("open details", () => {
  it("stay open while their row is on the page", () => {
    toggleCommitDetails("c2");
    const details = detailsOf("c2");
    stores.commitDetails.value = details;

    load(pageOf(["c1", "c2"]));

    expect(stores.expandedCommit.value).toBe("c2");
    expect(stores.commitDetails.value).toBe(details);
  });

  it("close when their row is gone, and their late answer is then refused", () => {
    toggleCommitDetails("c2");
    const detailsRequest = latest("git.commitDetails");

    load(pageOf(["c3"]));
    expect(stores.expandedCommit.value).toBeNull();
    expect(stores.commitDetails.value).toBeNull();

    expect(isCancelled(detailsRequest)).toBe(true);
    answer(detailsRequest, { commitDetails: detailsOf("c2") });
    expect(stores.commitDetails.value).toBeNull();
  });

  it("close for uncommitted changes that are no longer there", () => {
    toggleCommitDetails("*");

    load(pageOf(["c1"]));

    expect(stores.expandedCommit.value).toBeNull();
  });
});
