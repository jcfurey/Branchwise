import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit, gitClientFactory } from "@/backend/gitClient";
import { bisectResult, loadBisect } from "@/backend/queries/bisect";
import { repositoryQuery } from "@/backend/queries/repository";
import {
  loadCleanupPlan,
  loadFastForwardPlan,
  loadSubmodulePlan,
  loadSyncPlan,
  loadUpstreamPlan,
  submoduleComparison
} from "@/backend/queries/workflows";
import { loadWorkspace } from "@/backend/queries/workspace";
import type { RepositoryAction } from "@/backend/types";

import { makeRepo } from "@tests/backend/helpers";

// The running test's own repository, as `makeRepo` gave it; the `beforeEach` below sets it anew.
let repo = "";
let dirs: string[];
const git = () => createGit(repo, "git");
const read = (args: string[], cwd = repo) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const run = (action: RepositoryAction) => runRepositoryAction(git(), action);
function commit(message: string, cwd = repo) {
  read(["commit", "--allow-empty", "-m", message], cwd);
  return read(["rev-parse", "HEAD"], cwd);
}
function anotherRepo() {
  const dir = makeRepo();
  dirs.push(dir);
  return dir;
}
/**
 * Check out `branch` in a worktree of its own and stop there partway through `operation` on its
 * last two commits, which leaves that worktree on a detached HEAD until it returns to the branch.
 */
function stopElsewhere(branch: string, operation: "bisect" | "rebase") {
  const worktree = path.join(anotherRepo(), "worktree");
  read(["worktree", "add", "-q", worktree, branch]);
  if (operation === "bisect") {
    read(["bisect", "start", "HEAD", "HEAD~2"], worktree);
  } else {
    // The command run after the first commit fails, and the rebase stops there.
    expect(() =>
      read(["rebase", "--update-refs", "--exec", "false", "HEAD~2"], worktree)
    ).toThrow();
  }
  expect(read(["worktree", "list", "--porcelain"])).not.toContain(`refs/heads/${branch}`);
  return worktree;
}
beforeEach(() => {
  repo = makeRepo();
  dirs = [repo];
});
afterEach(() => {
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("submodule pointer review", () => {
  it("compares child contributions and stages/unstages only the parent gitlink", async () => {
    const child = anotherRepo();
    read(["-c", "protocol.file.allow=always", "submodule", "add", child, "module"]);
    read(["commit", "-am", "add module"]);
    const module = path.join(repo, "module");
    read(["config", "user.name", "Test"], module);
    read(["config", "user.email", "t@t"], module);
    const latest = commit("child change", module);
    fs.writeFileSync(path.join(repo, "other"), "unrelated staged change");
    read(["add", "other"]);
    const { plan, comparison } = await submoduleComparison(git(), "module", false, "git");
    expect(comparison?.rightOnly.entries.map((entry) => entry.hash)).toEqual([latest]);
    await run({ kind: "submodulePointer", operation: "stage", plan });
    const staged = await loadSubmodulePlan(git(), "module", "git");
    expect(staged.recorded).toBe(latest);
    expect(
      (await submoduleComparison(git(), "module", true, "git")).comparison?.rightOnly.entries[0]
        ?.hash
    ).toBe(latest);
    const entries = await loadWorkspace([repo], "git");
    expect(entries.find((entry) => entry.submodulePath === "module")?.committed).not.toBe(latest);
    await run({ kind: "submodulePointer", operation: "unstage", plan: staged });
    expect(read(["diff", "--cached", "--name-only"])).toBe("other");
    expect(read(["rev-parse", "HEAD"], module)).toBe(latest);
  });
  it("rejects a moved child and permits unstaging a newly added pointer", async () => {
    const child = anotherRepo();
    read(["-c", "protocol.file.allow=always", "submodule", "add", child, "module"]);
    const plan = await loadSubmodulePlan(git(), "module", "git");
    const module = path.join(repo, "module");
    read(["config", "user.name", "Test"], module);
    read(["config", "user.email", "t@t"], module);
    commit("moved", module);
    await expect(run({ kind: "submodulePointer", operation: "stage", plan })).rejects.toThrow(
      "changed"
    );
    await run({
      kind: "submodulePointer",
      operation: "unstage",
      plan: await loadSubmodulePlan(git(), "module", "git")
    });
    expect(read(["ls-files", "module"])).toBe("");
    expect(read(["diff", "--cached", "--name-only"])).toBe(".gitmodules");
  });
});

describe("synchronization previews", () => {
  async function remote() {
    const dest = anotherRepo();
    read(["remote", "add", "origin", dest]);
    await run({ kind: "fetch", remote: "origin" });
    read(["reset", "--hard", "origin/main"]);
    read(["branch", "--set-upstream-to=origin/main"]);
    return dest;
  }
  it("reviews incoming commits and applies exactly the fetched fast-forward", async () => {
    const dest = await remote();
    const incoming = commit("incoming", dest);
    await run({ kind: "fetch", remote: null });
    const plan = await loadUpstreamPlan(git());
    expect(plan.incoming.entries[0]?.hash).toBe(incoming);
    expect(plan.canFastForward).toBe(true);
    commit("newer unreviewed remote change", dest);
    await run({ kind: "sync", operation: "pull", plan, force: false, setUpstream: false });
    expect(read(["rev-parse", "HEAD"])).toBe(incoming);
  });
  it("rejects stale previews, divergence, dirty checkouts, and a branch occupied by another checkout", async () => {
    const dest = await remote();
    commit("incoming", dest);
    await run({ kind: "fetch", remote: null });
    const plan = await loadUpstreamPlan(git());
    fs.writeFileSync(path.join(repo, "f"), "dirty");
    await expect(
      run({ kind: "sync", operation: "pull", plan, force: false, setUpstream: false })
    ).rejects.toThrow("stash");
    read(["restore", "f"]);
    commit("outgoing");
    await expect(
      run({ kind: "sync", operation: "pull", plan, force: false, setUpstream: false })
    ).rejects.toThrow("changed");
    const diverged = await loadUpstreamPlan(git());
    expect(diverged.ahead).toBe(1);
    expect(diverged.behind).toBe(1);
    await expect(
      run({ kind: "sync", operation: "pull", plan: diverged, force: false, setUpstream: false })
    ).rejects.toThrow("fast-forwarded");
    read(["checkout", "-b", "different"]);
    await expect(
      run({ kind: "sync", operation: "pull", plan: diverged, force: false, setUpstream: false })
    ).rejects.toThrow("Check out");
  });
  it("previews a new remote branch and pushes its reviewed tip with tracking", async () => {
    const dest = await remote();
    commit("outgoing");
    const plan = await loadSyncPlan(git(), "main", "origin", "published");
    expect(plan.remoteHead).toBeNull();
    expect(plan.outgoing.entries[0]?.message).toBe("outgoing");
    await run({ kind: "sync", operation: "push", plan, force: false, setUpstream: true });
    expect(read(["rev-parse", "published"], dest)).toBe(plan.local);
    expect(read(["config", "branch.main.merge"])).toBe("refs/heads/published");
  });
  it.each<[string, () => void]>([
    [
      "from a clone that fetches only one branch",
      () => read(["config", "remote.origin.fetch", "+refs/heads/main:refs/remotes/origin/main"])
    ],
    [
      "whose fetches go to refs of another name",
      () => read(["config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/mirror/*"])
    ],
    ["beside a tag of the upstream's name", () => read(["tag", "origin/published"])]
  ])("sets the upstream of a new branch pushed %s", async (_, prepare) => {
    const dest = await remote();
    prepare();
    read(["checkout", "-q", "-b", "topic", "--no-track"]);
    const pushed = commit("outgoing");
    const plan = await loadSyncPlan(git(), "topic", "origin", "published");
    await expect
      .soft(run({ kind: "sync", operation: "push", plan, force: false, setUpstream: true }))
      .resolves.toBeUndefined();
    expect(read(["rev-parse", "published"], dest)).toBe(pushed);
    expect(read(["config", "branch.topic.remote"])).toBe("origin");
    expect(read(["config", "branch.topic.merge"])).toBe("refs/heads/published");
  });
  it("pulls with untracked files about, but not over one of them", async () => {
    const dest = await remote();
    fs.writeFileSync(path.join(dest, "added"), "theirs");
    read(["add", "added"], dest);
    const incoming = commit("adds a file", dest);
    await run({ kind: "fetch", remote: null });
    const plan = await loadUpstreamPlan(git());
    const pull = () =>
      run({ kind: "sync", operation: "pull", plan, force: false, setUpstream: false });

    fs.writeFileSync(path.join(repo, "added"), "mine");
    await expect(pull()).rejects.toThrow("added");
    expect(read(["rev-parse", "HEAD"])).toBe(plan.local);
    expect(fs.readFileSync(path.join(repo, "added"), "utf8")).toBe("mine");

    fs.renameSync(path.join(repo, "added"), path.join(repo, "notes"));
    await pull();
    expect(read(["rev-parse", "HEAD"])).toBe(incoming);
    expect(fs.readFileSync(path.join(repo, "notes"), "utf8")).toBe("mine");
  });
  it("does not pull while a submodule holds untracked files, which a pull may delete", async () => {
    const child = anotherRepo();
    const dest = await remote();
    read(["-c", "protocol.file.allow=always", "submodule", "add", child, "module"], dest);
    commit("adds a submodule", dest);
    await run({ kind: "fetch", remote: null });
    read(["merge", "--ff-only", "origin/main"]);
    read(["-c", "protocol.file.allow=always", "submodule", "update", "--init"]);
    read(["rm", "-rf", "module"], dest);
    fs.writeFileSync(path.join(dest, "module"), "a file of the submodule's name");
    read(["add", "module"], dest);
    commit("replaces the submodule", dest);
    await run({ kind: "fetch", remote: null });
    const untracked = path.join(repo, "module", "notes");
    fs.writeFileSync(untracked, "mine");
    const plan = await loadUpstreamPlan(git());
    await expect(
      run({ kind: "sync", operation: "pull", plan, force: false, setUpstream: false })
    ).rejects.toThrow("stash");
    expect(fs.readFileSync(untracked, "utf8")).toBe("mine");
  });
  it("keeps force-with-lease protection against an unobserved remote change", async () => {
    const dest = await remote();
    read(["config", "receive.denyCurrentBranch", "ignore"], dest);
    commit("local change");
    const plan = await loadUpstreamPlan(git());
    const remoteHead = commit("remote change", dest);
    await expect(
      run({ kind: "sync", operation: "push", plan, force: true, setUpstream: false })
    ).rejects.toThrow();
    expect(read(["rev-parse", "HEAD"], dest)).toBe(remoteHead);
  });
});

describe("merged branch cleanup", () => {
  it("excludes protected, checked-out, and unmerged branches and validates the selected tips", async () => {
    read(["branch", "merged"]);
    read(["branch", "occupied"]);
    const worktree = path.join(anotherRepo(), "worktree");
    read(["worktree", "add", worktree, "occupied"]);
    read(["checkout", "-b", "unmerged"]);
    commit("keep me");
    read(["checkout", "main"]);
    const plan = await loadCleanupPlan(git());
    expect(plan.branches.map((item) => item.name)).toEqual(["merged"]);
    read(["config", "branch.merged.description", "remove with branch"]);
    await run({ kind: "cleanup", plan });
    expect(read(["branch", "--no-color", "--list", "merged"])).toBe("");
    expect(read(["branch", "--no-color", "--list", "unmerged"])).toContain("unmerged");
    read(["branch", "merged"]);
    const stale = await loadCleanupPlan(git());
    read(["branch", "-f", "merged", "unmerged"]);
    await expect(run({ kind: "cleanup", plan: stale })).rejects.toThrow("changed");
  });

  it("leaves a symbolic branch, whose deletion would delete the branch it points to", async () => {
    read(["checkout", "-q", "-b", "develop"]);
    read(["branch", "merged"]);
    read(["symbolic-ref", "refs/heads/dev", "refs/heads/develop"]);
    const plan = await loadCleanupPlan(git());
    expect(plan.branches.map((item) => item.name)).toEqual(["merged"]);
    const alias = { name: "dev", hash: plan.base };
    await expect(
      run({ kind: "cleanup", plan: { base: plan.base, branches: [alias] } })
    ).rejects.toThrow("changed");
    await run({ kind: "cleanup", plan });
    expect(read(["for-each-ref", "--format=%(refname) %(symref)", "refs/heads/"])).toBe(
      "refs/heads/dev refs/heads/develop\nrefs/heads/develop \nrefs/heads/main"
    );
    expect(read(["status", "--porcelain"])).toBe("");
  });

  it.each(["bisect", "rebase"] as const)(
    "leaves a branch that a %s in another worktree returns to",
    async (operation) => {
      read(["branch", "merged"]);
      commit("one");
      read(["branch", "middle"]);
      commit("two");
      read(["branch", "release"]);
      const worktree = stopElsewhere("release", operation);
      const plan = await loadCleanupPlan(git());
      // A rebase that moves the branches it passes over holds those as well.
      expect(plan.branches.map((item) => item.name)).toEqual(
        operation === "rebase" ? ["merged"] : ["merged", "middle"]
      );
      const held = { name: "release", hash: plan.base };
      await expect(
        run({ kind: "cleanup", plan: { base: plan.base, branches: [held] } })
      ).rejects.toThrow("changed");
      await run({ kind: "cleanup", plan });
      read(operation === "bisect" ? ["bisect", "reset"] : ["rebase", "--abort"], worktree);
      expect(read(["branch", "--show-current"], worktree)).toBe("release");
    }
  );
});

describe("fast-forwarding branches", () => {
  /** Points `origin/<name>` at `hash` and makes it the upstream of the local branch `name`. */
  function track(name: string, hash: string) {
    read(["update-ref", `refs/remotes/origin/${name}`, hash]);
    read(["branch", `--set-upstream-to=origin/${name}`, name]);
  }
  /** A commit on top of `parent` that no branch points to, as a fetch would bring in. */
  function fetched(parent: string, message: string) {
    return read(["commit-tree", `${parent}^{tree}`, "-p", parent, "-m", message]);
  }
  const hash = (ref: string) => read(["rev-parse", ref]);

  beforeEach(() => {
    read(["remote", "add", "origin", "https://example.invalid/repo.git"]);
  });

  it("moves branches that are only behind and says why the others stay", async () => {
    const base = hash("HEAD");
    const ahead = fetched(fetched(base, "upstream 1"), "upstream 2");
    read(["branch", "behind", base]);
    track("behind", ahead);
    read(["branch", "div", base]);
    track("div", ahead);
    read(["checkout", "-q", "div"]);
    commit("local only");
    read(["checkout", "-q", "main"]);
    read(["branch", "elsewhere", base]);
    track("elsewhere", ahead);
    const other = path.join(anotherRepo(), "wt");
    read(["worktree", "add", "-q", other, "elsewhere"]);
    read(["branch", "fresh", base]);
    track("fresh", base);
    track("main", ahead);

    const plan = await loadFastForwardPlan(git());
    expect(plan.branches).toEqual([
      {
        name: "behind",
        upstream: "origin/behind",
        from: base,
        to: ahead,
        behind: 2,
        current: false
      },
      { name: "main", upstream: "origin/main", from: base, to: ahead, behind: 2, current: true }
    ]);
    expect(plan.skipped).toEqual([
      { name: "div", upstream: "origin/div", reason: "diverged" },
      { name: "elsewhere", upstream: "origin/elsewhere", reason: "worktree" }
    ]);

    await run({ kind: "fastForward", branches: plan.branches });
    expect(hash("behind")).toBe(ahead);
    expect(hash("HEAD")).toBe(ahead);
    expect(read(["status", "--porcelain"])).toBe("");
    // Branches that were not chosen, or could not move, are where they were.
    expect(hash("elsewhere")).toBe(base);
    expect(read(["reflog", "-1", "--format=%gs", "behind"])).toBe(
      "branchwise: fast-forward to origin/behind"
    );
  });

  it("leaves the checked-out branch alone while it has uncommitted changes", async () => {
    const base = hash("HEAD");
    track("main", fetched(base, "upstream"));
    fs.writeFileSync(path.join(repo, "f"), "edited");
    expect((await loadFastForwardPlan(git())).skipped).toEqual([
      { name: "main", upstream: "origin/main", reason: "uncommitted" }
    ]);
  });

  it("moves the checked-out branch whatever untracked files there are", async () => {
    const ahead = fetched(hash("HEAD"), "upstream");
    track("main", ahead);
    fs.writeFileSync(path.join(repo, "notes"), "mine");
    const plan = await loadFastForwardPlan(git());
    expect(plan.skipped).toEqual([]);
    await run({ kind: "fastForward", branches: plan.branches });
    expect(hash("main")).toBe(ahead);
    expect(read(["status", "--porcelain", "--untracked-files=all"])).toBe("?? notes");
  });

  it("does not list a symbolic branch, which would move the branch it points to", async () => {
    fs.writeFileSync(path.join(repo, "added"), "theirs");
    read(["add", "added"]);
    const ahead = commit("upstream");
    read(["reset", "-q", "--hard", "HEAD~1"]);
    read(["symbolic-ref", "refs/heads/alias", "refs/heads/main"]);
    track("main", ahead);
    track("alias", ahead);
    const plan = await loadFastForwardPlan(git());
    expect(plan.branches.map((branch) => branch.name)).toEqual(["main"]);
    expect(plan.skipped).toEqual([]);
    await expect(
      run({
        kind: "fastForward",
        branches: [{ ...plan.branches[0]!, name: "alias", current: false }]
      })
    ).rejects.toThrow("changed");
    expect(read(["status", "--porcelain"])).toBe("");
  });

  it.each(["bisect", "rebase"] as const)(
    "leaves a branch that a %s in another worktree returns to",
    async (operation) => {
      commit("one");
      const base = commit("two");
      read(["branch", "feature"]);
      track("feature", fetched(base, "upstream"));
      const worktree = stopElsewhere("feature", operation);
      const plan = await loadFastForwardPlan(git());
      expect(plan.branches).toEqual([]);
      expect(plan.skipped).toEqual([
        { name: "feature", upstream: "origin/feature", reason: "worktree" }
      ]);
      if (operation === "rebase") {
        expect(() => read(["rebase", "--continue"], worktree)).toThrow();
        read(["rebase", "--continue"], worktree);
        expect(read(["branch", "--show-current"], worktree)).toBe("feature");
      }
    }
  );

  it("refuses a reviewed plan once a branch or its upstream has moved, moving nothing", async () => {
    const base = hash("HEAD");
    const ahead = fetched(base, "upstream");
    read(["branch", "one", base]);
    track("one", ahead);
    read(["branch", "two", base]);
    track("two", ahead);
    const plan = await loadFastForwardPlan(git());
    read(["update-ref", "refs/remotes/origin/two", fetched(ahead, "later")]);

    await expect(run({ kind: "fastForward", branches: plan.branches })).rejects.toThrow(
      "The branches or their upstreams changed"
    );
    expect([hash("one"), hash("two")]).toEqual([base, base]);
    await expect(run({ kind: "fastForward", branches: [] })).rejects.toThrow();
  });
});

describe("guided bisect", () => {
  it("recognizes current and older Git completion logs, including custom terms", () => {
    const hash = "a".repeat(40);
    expect(bisectResult(`# first bad commit: [${hash}] regression`, "bad")).toBe(hash);
    expect(bisectResult(`# first 'bad' commit: [${hash}] regression`, "bad")).toBe(hash);
    expect(bisectResult(`# first 'broken' commit: [${hash}] regression`, "broken")).toBe(hash);
    expect(bisectResult(`# possible first 'bad' commit: [${hash}] regression`, "bad")).toBeNull();
  });
  it("finds the first bad commit and restores the original branch after reset", async () => {
    const good = read(["rev-parse", "HEAD"]);
    const hashes = [good];
    for (let index = 1; index <= 8; index++) {
      hashes.push(commit("revision " + index));
    }
    await run({ kind: "bisectStart", good, bad: "HEAD", expectedHead: hashes[8]! });
    for (let step = 0; step < 5; step++) {
      // Each classification depends on Git's next checkout.
      // eslint-disable-next-line no-await-in-loop
      const state = await loadBisect(git());
      expect(state).not.toBeNull();
      if (state!.firstBad) {
        expect(state!.firstBad).toBe(hashes[4]);
        break;
      }
      // eslint-disable-next-line no-await-in-loop
      await run({
        kind: "bisectMark",
        state: state!,
        mark: hashes.indexOf(state!.head) >= 4 ? "bad" : "good"
      });
    }
    const state = (await loadBisect(git()))!;
    expect(state.firstBad).toBe(hashes[4]);
    await expect(
      run({ kind: "saveStash", message: "blocked", includeUntracked: false })
    ).rejects.toThrow("bisect");
    await run({ kind: "bisectMark", state, mark: "reset" });
    expect(await loadBisect(git())).toBeNull();
    expect(read(["branch", "--show-current"])).toBe("main");
    expect(read(["rev-parse", "HEAD"])).toBe(hashes[8]);
  });
  it("rejects stale classifications and retains a skipped session for reset", async () => {
    const good = read(["rev-parse", "HEAD"]);
    commit("unknown");
    const bad = commit("bad");
    await run({ kind: "bisectStart", good, bad, expectedHead: bad });
    const state = (await loadBisect(git()))!;
    await run({ kind: "bisectMark", state, mark: "skip" });
    const skipped = (await loadBisect(git()))!;
    expect(skipped.skipped).toContain(state.head);
    expect(skipped.ambiguous).toBe(true);
    await expect(run({ kind: "bisectMark", state, mark: "bad" })).rejects.toThrow("changed");
    await run({ kind: "bisectMark", state: skipped, mark: "reset" });
    expect(read(["rev-parse", "HEAD"])).toBe(bad);
  });
});

it("cancels repository queries without affecting an independent Git client", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    repositoryQuery(gitClientFactory(repo, "git", controller.signal).getInstance(), {
      kind: "cleanupPlan"
    })
  ).rejects.toThrow();
  await expect(loadWorkspace([repo], "git", controller.signal)).rejects.toThrow();
  expect((await loadCleanupPlan(git())).base).toBe(read(["rev-parse", "HEAD"]));
});
