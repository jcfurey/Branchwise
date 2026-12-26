import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { deleteBranch } from "@/backend/actions/branch";
import { manageRemote } from "@/backend/actions/remotes";
import { recordedAction } from "@/backend/actions/safetyNet";
import * as gitClient from "@/backend/gitClient";
import { loadBatchPlan } from "@/backend/queries/history";
import { gitDirectory, loadRebasePlan } from "@/backend/queries/repository";
import type { ActionRequest } from "@/backend/types";
import { protectFromChanges } from "@/backend/utils/untracked";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

let repo: string;
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  fs.rmSync(repo, { recursive: true, force: true });
});

/**
 * Add empty commits with these messages to the current branch in one Git process, and return
 * their hashes oldest first. A process per commit takes about 40 seconds for 500 on Windows.
 */
function emptyCommits(messages: string[]): string[] {
  const branch = gitOutput(["symbolic-ref", "HEAD"], repo);
  const base = gitOutput(["rev-parse", "HEAD"], repo);
  const stream = messages
    .map((message, i) => {
      const data = Buffer.from(message);
      return [
        `commit ${branch}`,
        `committer T <t@t.com> ${1_700_000_000 + i} +0000`,
        `data ${data.length}`,
        data.toString(),
        ...(i === 0 ? [`from ${base}`] : []),
        ""
      ].join("\n");
    })
    .join("\n");
  execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: stream });
  git(["reset", "-q", "--hard"], repo);
  return gitOutput(["rev-list", "--reverse", `${base}..HEAD`], repo).split("\n");
}

/** A client that counts the Git processes simple-git starts. */
function countingClient() {
  const client = gitClient.createGit(repo, "git");
  // Config writes use a separate client with permission for that one setting.
  const writes = vi.spyOn(gitClient, "writeLocalConfig");
  const raw = vi.spyOn(client, "raw");
  const getConfig = vi.spyOn(client, "getConfig");
  const getRemotes = vi.spyOn(client, "getRemotes");
  return {
    client,
    processes: () =>
      raw.mock.calls.length +
      getConfig.mock.calls.length +
      getRemotes.mock.calls.length +
      writes.mock.calls.length
  };
}

it("renames a remote with 1,000 branches in a few Git processes", async () => {
  repo = makeRepo();
  git(["remote", "add", "origin", "."], repo);
  const head = gitOutput(["rev-parse", "HEAD"], repo);
  execFileSync("git", ["update-ref", "--stdin"], {
    cwd: repo,
    input: Array.from({ length: 1000 }, (_, i) => `create refs/heads/branch-${i} ${head}\n`).join(
      ""
    )
  });
  git(["config", "remote.pushDefault", "origin"], repo);
  git(["config", "branch.branch-7.pushRemote", "origin"], repo);
  git(["config", "branch.Branch.Case.pushRemote", "origin"], repo);
  git(["config", "branch.branch-8.pushRemote", "other"], repo);

  const { client, processes } = countingClient();
  const started = performance.now();
  await manageRemote(client, { kind: "renameRemote", name: "origin", newName: "upstream" });
  const elapsed = performance.now() - started;

  expect(gitOutput(["config", "remote.pushDefault"], repo)).toBe("upstream");
  expect(gitOutput(["config", "branch.branch-7.pushRemote"], repo)).toBe("upstream");
  expect(gitOutput(["config", "branch.Branch.Case.pushRemote"], repo)).toBe("upstream");
  expect(gitOutput(["config", "branch.branch-8.pushRemote"], repo)).toBe("other");
  expect(processes()).toBeLessThan(20);
  if (process.platform === "linux") {
    expect(elapsed).toBeLessThan(1000);
  }
});

it("reads a 500-commit rebase plan with its messages in one log", async () => {
  repo = makeRepo();
  const base = gitOutput(["rev-parse", "HEAD"], repo);
  const hashes = emptyCommits(
    Array.from({ length: 500 }, (_, i) => `commit ${i}\n\nbody ${i}\n\ttabbed\n`)
  );
  const { client, processes } = countingClient();
  const plan = await loadRebasePlan(client, base);
  expect(plan.entries).toHaveLength(500);
  expect(plan.entries[0]).toMatchObject({
    action: "pick",
    message: "commit 0\n\nbody 0\n\ttabbed"
  });
  expect(plan.entries.map((entry) => entry.hash)).toEqual(hashes);
  expect(processes()).toBeLessThan(10);
});

it("reads a batch plan in the order given, in one log", async () => {
  repo = makeRepo();
  const hashes = emptyCommits(Array.from({ length: 50 }, (_, i) => `batch ${i}\n`));
  const order = [hashes[3]!, hashes[40]!, hashes[0]!, ...hashes.slice(10, 20)];
  const { client, processes } = countingClient();
  const plan = await loadBatchPlan(client, order);
  expect(plan.entries.map((entry) => entry.hash)).toEqual(order);
  expect(plan.entries[1]).toMatchObject({ message: "batch 40" });
  expect(processes()).toBeLessThan(10);
  await expect(loadBatchPlan(client, [hashes[0]!, "f".repeat(40)])).rejects.toThrow();
});

it("asks once per action where the repository and its Git directory are", async () => {
  repo = makeRepo();
  git(["branch", "gone"], repo);
  const client = gitClient.createGit(repo, "git");
  const raw = vi.spyOn(client, "raw");
  const request = {
    command: "deleteBranch",
    repo,
    branchName: "gone",
    forceDelete: false
  } satisfies ActionRequest;
  await recordedAction(client, request, () => deleteBranch(client, request));
  expect(gitOutput(["branch", "--list", "gone"], repo)).toBe("");
  const questions = raw.mock.calls.map(([args]) => String(args));
  expect(questions.filter((args) => args === "rev-parse,--absolute-git-dir")).toHaveLength(1);
  expect(questions.filter((args) => args === "rev-parse,--show-toplevel").length).toBeLessThan(2);
});

it("asks again for a Git directory it could not learn", async () => {
  repo = makeRepo();
  const client = gitClient.createGit(repo, "git");
  vi.spyOn(client, "raw").mockRejectedValueOnce(new Error("no answer"));
  await expect(gitDirectory(client)).rejects.toThrow("no answer");
  expect(fs.realpathSync(await gitDirectory(client))).toBe(fs.realpathSync(repo + "/.git"));
});

it("looks for files in the way of 500 commits in as few Git processes as for one", async () => {
  repo = makeRepo();
  const hashes = emptyCommits(Array.from({ length: 498 }, (_, i) => `commit ${i}\n`));
  fs.writeFileSync(path.join(repo, "settings"), "tracked for a while");
  git(["add", "settings"], repo);
  git(["commit", "-qm", "with settings"], repo);
  hashes.push(gitOutput(["rev-parse", "HEAD"], repo));
  git(["rm", "-q", "settings"], repo);
  git(["commit", "-qm", "without settings"], repo);
  hashes.push(gitOutput(["rev-parse", "HEAD"], repo));

  const trace = path.join(repo, ".git", "trace");
  vi.stubEnv("GIT_TRACE", trace);
  const processes = async (commits: string[]) => {
    fs.writeFileSync(trace, "");
    await protectFromChanges(
      gitClient.createGit(repo, "git"),
      commits.map((commit) => [commit])
    );
    return fs.readFileSync(trace, "utf8").split("built-in: git").length - 1;
  };
  const one = await processes(hashes.slice(-2, -1));
  expect(one).toBeGreaterThan(0);
  expect(one).toBeLessThan(6);
  expect(await processes(hashes)).toBe(one);
  fs.writeFileSync(path.join(repo, "settings"), "my own");
  await expect(processes(hashes)).rejects.toThrow(/settings/);
});
