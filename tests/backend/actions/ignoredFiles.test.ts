import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { checkoutBranch } from "@/backend/actions/branch";
import { checkoutCommit } from "@/backend/actions/commit";
import { mergeBranch } from "@/backend/actions/merge";
import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { loadBulkSyncPlan, loadFastForwardPlan } from "@/backend/queries/workflows";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";

const repo = freshRepo((dir) => {
  git(["checkout", "-qb", "topic"], dir);
  writeFileSync(path.join(dir, "local.txt"), "incoming");
  git(["add", "local.txt"], dir);
  git(["commit", "-qm", "incoming file"], dir);
  git(["checkout", "-q", "main"], dir);
  git(["remote", "add", "origin", "."], dir);
  git(["update-ref", "refs/remotes/origin/main", "topic"], dir);
  git(["branch", "--set-upstream-to=origin/main", "main"], dir);
  writeFileSync(path.join(dir, ".git", "info", "exclude"), "local.txt\n");
  writeFileSync(path.join(dir, "local.txt"), "private local changes");
});
const head = () => gitOutput(["rev-parse", "HEAD"], repo());

describe("ignored files in the path of an incoming tracked file", () => {
  it("allows a merge that respects a file deletion on our side", async () => {
    // Both branches started with local.txt. We stopped tracking it and kept a private copy.
    git(["reset", "--soft", "topic"], repo());
    git(["commit", "-qm", "stop tracking local.txt"], repo());
    const next = gitOutput(
      ["commit-tree", "topic^{tree}", "-p", "topic", "-m", "other work"],
      repo()
    );
    git(["branch", "-f", "topic", next], repo());
    await mergeBranch(
      createGit(repo(), "git"),
      { branchName: "topic", createNewCommit: true },
      "git"
    );
    expect(gitOutput(["rev-parse", "HEAD^2"], repo())).toBe(next);
    expect(gitOutput(["ls-files", "local.txt"], repo())).toBe("");
    expect(readFileSync(path.join(repo(), "local.txt"), "utf8")).toBe("private local changes");
  });

  it.each([
    "branch",
    "commit",
    "tracking branch",
    "update",
    "pull",
    "fast-forward",
    "merge"
  ] as const)("keeps local data during %s", async (operation) => {
    const client = createGit(repo(), "git");
    const start = head();
    const change = async () => {
      switch (operation) {
        case "branch":
          return checkoutBranch(client, { branchName: "topic", remoteBranch: null });
        case "commit":
          return checkoutCommit(client, { commitHash: gitOutput(["rev-parse", "topic"], repo()) });
        case "tracking branch":
          return checkoutBranch(client, { branchName: "local-copy", remoteBranch: "origin/main" });
        case "update":
          return checkoutBranch(client, { branchName: "main", remoteBranch: "origin/main" });
        case "pull": {
          const { syncs } = await loadBulkSyncPlan(client, "pull");
          if (syncs.length !== 1) {
            throw new Error("Unexpected number of syncs");
          }
          return runRepositoryAction(
            client,
            { kind: "sync", operation: "pull", plan: syncs[0]!, setUpstream: false, force: false },
            "git"
          );
        }
        case "fast-forward": {
          const { branches } = await loadFastForwardPlan(client);
          if (branches.length !== 1) {
            throw new Error("Unexpected number of branches");
          }
          return runRepositoryAction(client, { kind: "fastForward", branches }, "git");
        }
        case "merge":
          return mergeBranch(client, { branchName: "topic", createNewCommit: true }, "git");
      }
    };
    await expect.soft(change()).rejects.toThrow(/local.txt/);
    expect.soft(head()).toBe(start);
    expect(readFileSync(path.join(repo(), "local.txt"), "utf8")).toBe("private local changes");
  });
});
