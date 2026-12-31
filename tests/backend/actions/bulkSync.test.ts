import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { repositoryQuery } from "@/backend/queries/repository";
import { loadUpstreamPlan } from "@/backend/queries/workflows";
import type { BulkSyncPlan } from "@/backend/types";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

// One shared remote, as several clones of a project in a workspace would have.
let folder: string;
let origin: string;
beforeEach(() => {
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "bw-bulk-")));
  const seed = makeRepo();
  git(["clone", "-q", "--bare", seed, "origin.git"], folder);
  fs.rmSync(seed, { recursive: true, force: true });
  origin = path.join(folder, "origin.git");
});
afterEach(() => {
  fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

function clone(name: string) {
  git(["clone", "-q", "origin.git", name], folder);
  const dir = path.join(folder, name);
  git(["config", "user.name", "T"], dir);
  git(["config", "user.email", "t@t.com"], dir);
  return dir;
}
function commit(dir: string, file: string, content: string) {
  fs.writeFileSync(path.join(dir, file), content);
  git(["add", "--", file], dir);
  git(["commit", "-q", "-m", content], dir);
  return gitOutput(["rev-parse", "HEAD"], dir);
}
let published = 0;
/** Another clone publishes a commit to `branch` of the shared remote. */
function publish(branch = "main") {
  published++;
  const peer = clone(`peer-${published}`);
  git(["checkout", "-q", "-B", branch, `origin/${branch}`], peer);
  const hash = commit(peer, "incoming", `incoming ${published} on ${branch}`);
  git(["push", "-q", "origin", branch], peer);
  return hash;
}
async function plan(dir: string, operation: "pull" | "push"): Promise<BulkSyncPlan> {
  const data = await repositoryQuery(createGit(dir, "git"), { kind: "bulkSyncPlan", operation });
  expect(data.kind).toBe("bulkSyncPlan");
  return (data as { plan: BulkSyncPlan }).plan;
}
/** Run every sync of a plan as the page does: one reviewed sync per branch, never forced. */
async function apply(dir: string, bulk: BulkSyncPlan) {
  for (const sync of bulk.syncs) {
    // eslint-disable-next-line no-await-in-loop
    await runRepositoryAction(createGit(dir, "git"), {
      kind: "sync",
      operation: bulk.operation,
      plan: sync,
      force: false,
      setUpstream: false
    });
  }
}
/** Every ref, the work tree and index, and the stashes. */
const snapshot = (dir: string) => [
  gitOutput(["for-each-ref"], dir),
  gitOutput(["status", "--porcelain=v2", "--branch"], dir),
  gitOutput(["stash", "list"], dir)
];

describe("pulling across the workspace", () => {
  it("fast-forwards only the clean branch that is strictly behind, and leaves the rest alone", async () => {
    const behind = clone("behind");
    const dirty = clone("dirty");
    const diverged = clone("diverged");
    const current = clone("current");
    const incoming = publish();
    git(["pull", "-q", "--ff-only"], current);
    fs.writeFileSync(path.join(dirty, "f"), "uncommitted");
    commit(diverged, "local", "local work");
    for (const dir of [behind, dirty, diverged]) {
      git(["fetch", "-q", "origin"], dir);
    }
    const before = [dirty, diverged, current].map(snapshot);
    const plans = await Promise.all(
      [behind, dirty, diverged, current].map((dir) => plan(dir, "pull"))
    );
    expect(plans.map(({ syncs, skipped }) => [syncs.length, skipped])).toStrictEqual([
      [1, []],
      [0, [{ branch: "main", reason: "uncommitted" }]],
      [0, [{ branch: "main", reason: "diverged" }]],
      [0, [{ branch: "main", reason: "upToDate" }]]
    ]);
    expect(plans[0]!.syncs[0]).toMatchObject({
      branch: "main",
      remote: "origin",
      remoteBranch: "main",
      remoteHead: incoming,
      canFastForward: true
    });

    for (const [index, dir] of [behind, dirty, diverged, current].entries()) {
      // eslint-disable-next-line no-await-in-loop
      await apply(dir, plans[index]!);
    }
    expect(gitOutput(["rev-parse", "HEAD"], behind)).toBe(incoming);
    expect(gitOutput(["status", "--porcelain"], behind)).toBe("");
    expect([dirty, diverged, current].map(snapshot)).toStrictEqual(before);
  });

  it("reads plans without changing anything, and pulls only what was fetched", async () => {
    const behind = clone("behind");
    const incoming = publish();
    git(["fetch", "-q", "origin"], behind);
    publish();
    const before = snapshot(behind);
    const bulk = await plan(behind, "pull");
    expect(snapshot(behind)).toStrictEqual(before);
    await apply(behind, bulk);
    expect(gitOutput(["rev-parse", "HEAD"], behind)).toBe(incoming);
  });

  it("skips a repository mid-operation, with HEAD detached, or without an upstream", async () => {
    const stopped = clone("stopped");
    const detached = clone("detached");
    const unpublished = clone("unpublished");
    publish();
    for (const dir of [stopped, detached, unpublished]) {
      git(["fetch", "-q", "origin"], dir);
    }
    git(["checkout", "-q", "-b", "clash"], stopped);
    commit(stopped, "f", "theirs");
    git(["checkout", "-q", "main"], stopped);
    commit(stopped, "f", "ours");
    expect(() => git(["merge", "-q", "clash"], stopped)).toThrow();
    git(["checkout", "-q", "--detach"], detached);
    git(["checkout", "-q", "-b", "local-only"], unpublished);
    const before = [stopped, detached, unpublished].map(snapshot);
    const plans = await Promise.all(
      [stopped, detached, unpublished].map((dir) => plan(dir, "pull"))
    );
    expect(plans.map((item) => [item.syncs, item.skipped])).toStrictEqual([
      [[], [{ branch: "main", reason: "operation" }]],
      [[], [{ branch: "", reason: "detached" }]],
      [[], [{ branch: "local-only", reason: "noUpstream" }]]
    ]);
    expect([stopped, detached, unpublished].map(snapshot)).toStrictEqual(before);
  });

  it("pulls with an untracked file about, but keeps one that is in the way", async () => {
    const clear = clone("clear");
    const blocked = clone("blocked");
    const incoming = publish();
    for (const dir of [clear, blocked]) {
      git(["fetch", "-q", "origin"], dir);
    }
    fs.writeFileSync(path.join(clear, "notes"), "mine");
    fs.writeFileSync(path.join(blocked, "incoming"), "mine");
    await apply(clear, await plan(clear, "pull"));
    expect(gitOutput(["rev-parse", "HEAD"], clear)).toBe(incoming);
    expect(gitOutput(["status", "--porcelain", "--untracked-files=all"], clear)).toBe("?? notes");

    const before = snapshot(blocked);
    await expect(apply(blocked, await plan(blocked, "pull"))).rejects.toThrow("incoming");
    expect(snapshot(blocked)).toStrictEqual(before);
    expect(fs.readFileSync(path.join(blocked, "incoming"), "utf8")).toBe("mine");
  });

  it("refuses a reviewed pull once the work tree has changed, and moves nothing", async () => {
    const behind = clone("behind");
    publish();
    git(["fetch", "-q", "origin"], behind);
    const bulk = await plan(behind, "pull");
    fs.writeFileSync(path.join(behind, "f"), "edited after the review");
    const before = snapshot(behind);
    await expect(apply(behind, bulk)).rejects.toThrow("Commit or stash your changes");
    expect(snapshot(behind)).toStrictEqual(before);
  });
});

describe("pushing across the workspace", () => {
  it("pushes every branch strictly ahead of its upstream, and skips the others", async () => {
    const dir = clone("work");
    git(["push", "-q", "origin", "main:topic", "main:stale", "main:gone"], dir);
    git(["fetch", "-q", "origin"], dir);
    for (const name of ["topic", "stale", "gone"]) {
      git(["branch", "-q", "--track", name, `origin/${name}`], dir);
    }
    const mainHead = commit(dir, "f", "main work");
    git(["checkout", "-q", "topic"], dir);
    const topicHead = commit(dir, "f", "topic work");
    git(["checkout", "-q", "stale"], dir);
    commit(dir, "f", "stale work");
    git(["checkout", "-q", "-b", "local-only"], dir);
    commit(dir, "f", "unpublished work");
    git(["checkout", "-q", "main"], dir);
    publish("stale");
    git(["push", "-q", "origin", "--delete", "gone"], dir);
    git(["fetch", "-q", "--prune", "origin"], dir);

    const bulk = await plan(dir, "push");
    expect(bulk.syncs.map((sync) => [sync.branch, sync.remoteBranch, sync.local])).toStrictEqual([
      ["main", "main", mainHead],
      ["topic", "topic", topicHead]
    ]);
    expect(bulk.skipped).toStrictEqual([
      { branch: "gone", reason: "upstreamGone" },
      { branch: "stale", reason: "diverged" }
    ]);
    const remoteBefore = gitOutput(["for-each-ref", "refs/heads/stale"], origin);
    await apply(dir, bulk);
    expect(gitOutput(["rev-parse", "main", "topic"], origin).split("\n")).toStrictEqual([
      mainHead,
      topicHead
    ]);
    // Nothing forced, nothing recreated, nothing published that had no upstream.
    expect(gitOutput(["for-each-ref", "refs/heads/stale"], origin)).toBe(remoteBefore);
    expect(gitOutput(["for-each-ref", "refs/heads/gone", "refs/heads/local-only"], origin)).toBe(
      ""
    );
  });

  it("leaves out a branch whose upstream is a shared branch with another name", async () => {
    const dir = clone("started");
    git(["push", "-q", "origin", "main:topic", "main:develop", "main:other"], dir);
    git(["fetch", "-q", "origin"], dir);
    // As `git checkout -b feature origin/main` does unless told otherwise.
    git(["checkout", "-q", "-b", "feature", "--track", "origin/main"], dir);
    commit(dir, "f", "unreviewed feature");
    git(["checkout", "-q", "-b", "topic", "--track", "origin/topic"], dir);
    git(["checkout", "-q", "-b", "topic-2", "--track", "origin/topic"], dir);
    commit(dir, "f", "unreviewed topic");
    git(["checkout", "-q", "-b", "fix", "--track", "origin/develop"], dir);
    commit(dir, "f", "unreviewed fix");
    git(["checkout", "-q", "-b", "renamed", "--track", "origin/other"], dir);
    const pushed = commit(dir, "f", "to a branch only this one follows");
    git(["remote", "set-head", "origin", "develop"], dir);

    const bulk = await plan(dir, "push");
    expect(bulk.syncs.map((sync) => [sync.branch, sync.remoteBranch])).toStrictEqual([
      ["renamed", "other"]
    ]);
    expect(bulk.skipped).toStrictEqual([
      { branch: "feature", reason: "sharedUpstream" },
      { branch: "fix", reason: "sharedUpstream" },
      { branch: "topic-2", reason: "sharedUpstream" }
    ]);
    const shared = ["for-each-ref", "refs/heads/main", "refs/heads/topic", "refs/heads/develop"];
    const before = gitOutput(shared, origin);
    await apply(dir, bulk);
    expect(gitOutput(shared, origin)).toBe(before);
    expect(gitOutput(["rev-parse", "other"], origin)).toBe(pushed);
  });

  it("still pushes a branch to the remote's branch of the same name when others follow it", async () => {
    const dir = clone("both");
    git(["branch", "-q", "--track", "feature", "origin/main"], dir);
    commit(dir, "f", "work on main");
    const bulk = await plan(dir, "push");
    expect(bulk.syncs.map((sync) => sync.branch)).toStrictEqual(["main"]);
    expect(bulk.skipped).toStrictEqual([]);
  });

  it("skips a repository whose branches have no upstream, and changes nothing there", async () => {
    const lone = makeRepo();
    try {
      git(["remote", "add", "origin", origin], lone);
      commit(lone, "f", "never published");
      const before = snapshot(lone);
      const remoteBefore = gitOutput(["for-each-ref"], origin);
      const bulk = await plan(lone, "push");
      expect(bulk).toStrictEqual({
        operation: "push",
        syncs: [],
        skipped: [{ branch: "main", reason: "noUpstream" }]
      });
      await apply(lone, bulk);
      expect(snapshot(lone)).toStrictEqual(before);
      expect(gitOutput(["for-each-ref"], origin)).toBe(remoteBefore);
    } finally {
      fs.rmSync(lone, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("reports a repository with nothing to push, and skips one mid-operation", async () => {
    const level = clone("level");
    const stopped = clone("stopped");
    commit(stopped, "f", "ahead");
    git(["checkout", "-q", "-b", "clash", "HEAD~1"], stopped);
    commit(stopped, "f", "theirs");
    git(["checkout", "-q", "main"], stopped);
    expect(() => git(["merge", "-q", "clash"], stopped)).toThrow();
    expect((await plan(level, "push")).skipped).toStrictEqual([
      { branch: "main", reason: "upToDate" }
    ]);
    expect(await plan(stopped, "push")).toStrictEqual({
      operation: "push",
      syncs: [],
      skipped: [{ branch: "main", reason: "operation" }]
    });
  });
});

it("reads many outgoing branches without loading either side's history or starting Git per branch", async () => {
  const dir = clone("many");
  const remoteHead = gitOutput(["rev-parse", "HEAD"], dir);
  const names = Array.from({ length: 12 }, (_, index) => `wip/${index}`);
  git(["push", "-q", "origin", ...names.map((name) => `main:refs/heads/${name}`)], dir);
  const local = commit(dir, "f", "one outgoing commit");
  // The local tips coincide, as after several branches were created from the same commit.
  for (const name of names) {
    git(["branch", name, "HEAD"], dir);
    git(["branch", `--set-upstream-to=origin/${name}`, name], dir);
  }
  const client = createGit(dir, "git");
  const raw = vi.spyOn(client, "raw");
  const remotes = vi.spyOn(client, "getRemotes");
  const status = vi.spyOn(client, "status");
  const result = await repositoryQuery(client, { kind: "bulkSyncPlan", operation: "push" });
  if (result.kind !== "bulkSyncPlan") {
    throw new Error("Expected a workspace plan.");
  }
  expect(result.plan.syncs).toHaveLength(13);
  for (const sync of result.plan.syncs) {
    expect(sync).toMatchObject({
      remote: "origin",
      remoteBranch: sync.branch,
      local,
      remoteHead,
      ahead: 1,
      behind: 0,
      canFastForward: false
    });
    expect(sync).not.toHaveProperty("outgoing");
    expect(sync).not.toHaveProperty("incoming");
  }
  expect(status).not.toHaveBeenCalled();
  expect(raw.mock.calls.length + remotes.mock.calls.length).toBe(2);

  commit(dir, "f", "work after the preview");
  await expect(apply(dir, result.plan)).rejects.toThrow("changed");
  expect(gitOutput(["rev-parse", "main"], origin)).toBe(remoteHead);
});

it("identifies detached and unborn checkouts without scanning their working trees for a push", async () => {
  const dir = clone("detached");
  git(["checkout", "-q", "--detach"], dir);
  expect((await plan(dir, "push")).skipped).toEqual([{ branch: "", reason: "upToDate" }]);
  const unborn = path.join(folder, "unborn");
  git(["init", "-q", "-b", "unborn", unborn], folder);
  expect((await plan(unborn, "push")).skipped).toEqual([
    { branch: "unborn", reason: "noUpstream" }
  ]);
});

it("keeps a nested remote name and a slash in the upstream branch distinct", async () => {
  const dir = clone("nested");
  git(["remote", "add", "team/upstream", origin], dir);
  git(["update-ref", "refs/remotes/team/upstream/topic/pr", "HEAD"], dir);
  git(["branch", "--set-upstream-to=team/upstream/topic/pr", "main"], dir);
  commit(dir, "f", "new");
  const bulk = await plan(dir, "push");
  expect(bulk.syncs).toMatchObject([
    { branch: "main", remote: "team/upstream", remoteBranch: "topic/pr" }
  ]);
});

it("uses the remote branch behind a custom fetch mapping for both review and execution", async () => {
  const dir = clone("remapped");
  const remoteHead = gitOutput(["rev-parse", "HEAD"], dir);
  git(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/mirror/*"], dir);
  git(["fetch", "-q", "origin"], dir);
  git(["update-ref", "-d", "refs/remotes/origin/main"], dir);
  const local = commit(dir, "f", "ready to publish");
  const bulk = await plan(dir, "push");
  const expected = { branch: "main", remote: "origin", remoteBranch: "main", local, remoteHead };
  expect(bulk.syncs).toMatchObject([expected]);
  expect.soft(await loadUpstreamPlan(createGit(dir, "git"))).toMatchObject(expected);
  await apply(dir, bulk);
  expect(gitOutput(["rev-parse", "refs/heads/main"], origin)).toBe(local);
  expect(gitOutput(["for-each-ref", "refs/heads/mirror"], origin)).toBe("");
});

it("refuses a bulk push when the upstream changed even if both remote tips still match", async () => {
  const dir = clone("retargeted");
  git(["push", "-q", "origin", "main:other"], dir);
  const before = gitOutput(["rev-parse", "HEAD"], dir);
  commit(dir, "f", "outgoing");
  const bulk = await plan(dir, "push");
  git(["branch", "--set-upstream-to=origin/other", "main"], dir);
  await expect(apply(dir, bulk)).rejects.toThrow(/changed/);
  expect(gitOutput(["rev-parse", "main", "other"], origin).split("\n")).toEqual([before, before]);
});

it("revalidates a reviewed pull without rereading either history", async () => {
  const dir = clone("recheck");
  const target = publish();
  git(["fetch", "-q", "origin"], dir);
  const bulk = await plan(dir, "pull");
  const client = createGit(dir, "git");
  const raw = vi.spyOn(client, "raw");
  await runRepositoryAction(client, {
    kind: "sync",
    operation: "pull",
    plan: bulk.syncs[0]!,
    setUpstream: false,
    force: false
  });
  expect(gitOutput(["rev-parse", "HEAD"], dir)).toBe(target);
  expect(raw.mock.calls.map(([args]) => [args].flat()[0])).not.toContain("log");
});
