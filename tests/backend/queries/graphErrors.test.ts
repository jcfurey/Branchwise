import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadBranches } from "@/backend/queries/loadBranches";
import { loadCommits } from "@/backend/queries/loadCommits";
import { readGit } from "@/backend/utils/runGit";

import { git, makeRepo } from "@tests/backend/helpers";
import { watchStatus } from "@tests/backend/queries/loadCommits/fixtures";

vi.mock(import("@/backend/utils/runGit"), { spy: true });

let repo: string;
beforeEach(() => {
  repo = makeRepo();
});
// A query that fails early leaves its other Git reads running, and Windows keeps the folder
// locked until they exit.
afterEach(() => rmSync(repo, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
const input = {
  branchName: "",
  maxCommits: 300,
  showRemoteBranches: true,
  hard: true,
  dateType: "Author Date" as const,
  showUncommittedChanges: true
};

it("reports an invalid revision instead of successful empty history", async () => {
  await expect(
    loadCommits(createGit(repo, "git"), { ...input, branchName: "missing-branch" })
  ).rejects.toThrow();
});

it.each(["removed repository", "invalid Git executable"])(
  "reports %s for both graph queries",
  async (failure) => {
    const client = createGit(
      repo,
      failure === "invalid Git executable" ? join(repo, "missing-git") : "git"
    );
    if (failure === "removed repository") {
      rmSync(repo, { recursive: true, force: true });
    }
    await expect(loadCommits(client, input)).rejects.toThrow();
    await expect(
      loadBranches(client, { showRemoteBranches: true, hard: true, repo, gitPath: "git" })
    ).rejects.toThrow();
  }
);

it.each(["show-ref", "remote"])("propagates %s failures", async (command) => {
  const client = createGit(repo, "git");
  const original = client.raw.bind(client);
  const pending: PromiseLike<unknown>[] = [];
  vi.spyOn(client, "raw").mockImplementation((...args) => {
    if (Array.isArray(args[0]) && args[0][0] === command) {
      return Promise.reject(new Error("Git read denied")) as ReturnType<typeof client.raw>;
    }
    const task = original(...args);
    pending.push(task);
    return task;
  });
  try {
    await expect(
      loadCommits(client, { ...input, hiddenRemotes: command === "remote" ? ["origin"] : [] })
    ).rejects.toThrow("Git read denied");
  } finally {
    // A rejected Promise.all can leave sibling Git processes holding the repo open on Windows.
    await Promise.allSettled(pending);
  }
});

it("propagates log failures", async () => {
  vi.mocked(readGit).mockRejectedValueOnce(new Error("Git read denied"));
  await expect(loadCommits(createGit(repo, "git"), input)).rejects.toThrow("Git read denied");
  // The failure is not remembered.
  expect((await loadCommits(createGit(repo, "git"), input)).commits).toHaveLength(1);
});

it("does not report a clean working tree when status fails", async () => {
  const client = createGit(repo, "git");
  watchStatus(client, new Error("index unreadable"));
  // Signatures are read beside the status. Left running after it fails, that Git process can keep
  // the folder locked on a busy Windows runner for longer than the clean-up tries.
  await expect(loadCommits(client, { ...input, showSignatures: false })).rejects.toThrow(
    "index unreadable"
  );
});

it("treats an unborn repository as a successful empty result", async () => {
  const empty = mkdtempSync(join(tmpdir(), "ngg-empty-"));
  try {
    git(["init", "-b", "main"], empty);
    expect(await loadCommits(createGit(empty, "git"), input)).toMatchObject({
      commits: [],
      head: null
    });
    expect(
      await loadBranches(createGit(empty, "git"), {
        showRemoteBranches: true,
        hard: true,
        repo: empty,
        gitPath: "git"
      })
    ).toMatchObject({ branches: [], isRepo: true });
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});
