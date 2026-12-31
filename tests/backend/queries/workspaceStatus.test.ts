import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadWorkspace, submoduleLinks } from "@/backend/queries/workspace";
import type { WorkspaceEntry } from "@/backend/types";
import { normalizeRepoPath } from "@/backend/utils/repoPath";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

function repo() {
  const dir = makeRepo();
  dirs.push(dir);
  return dir;
}
function commit(dir: string, file: string, content: string) {
  fs.writeFileSync(path.join(dir, file), content);
  git(["add", "--", file], dir);
  git(["commit", "-q", "-m", `${file}: ${content}`], dir);
}
/** A repository cloned from a bare copy of a fresh one, with `main` tracking `origin/main`. */
function clone() {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "bw-status-")));
  dirs.push(folder);
  git(["clone", "-q", "--bare", repo(), "origin.git"], folder);
  git(["clone", "-q", "origin.git", "local"], folder);
  const dir = path.join(folder, "local");
  git(["config", "user.name", "T"], dir);
  git(["config", "user.email", "t@t.com"], dir);
  return dir;
}
async function status(dir: string): Promise<WorkspaceEntry> {
  const [entry] = await loadWorkspace([dir], "git");
  expect(entry?.error).toBeNull();
  return entry!;
}
/** Everything a read-only query must leave as it was. */
const snapshot = (dir: string) => [
  gitOutput(["status", "--porcelain=v2", "--branch"], dir),
  gitOutput(["for-each-ref"], dir),
  gitOutput(["stash", "list"], dir),
  fs.readdirSync(path.join(dir, ".git")).toSorted()
];

it("reports a clean repository with nothing waiting", async () => {
  const dir = clone();
  expect(await status(dir)).toMatchObject({
    branch: "main",
    operation: null,
    conflicts: 0,
    stashes: 0,
    detached: false,
    upstream: "origin/main",
    aheadBranches: 0,
    remotes: 1,
    // A clone fetches, but writes no FETCH_HEAD.
    fetched: null
  });
});

it("counts each changed, staged, renamed and untracked file once, and reads how far HEAD is from its upstream", async () => {
  const dir = clone();
  commit(dir, "a", "one\n");
  commit(dir, "b", "two\n");
  git(["push", "-q", "origin", "main"], dir);
  git(["reset", "-q", "--hard", "HEAD~1"], dir);
  commit(dir, "c", "three\n");
  // Behind by the pushed commit, ahead by the new one.
  fs.writeFileSync(path.join(dir, "a"), "changed\n");
  fs.writeFileSync(path.join(dir, "new file"), "untracked\n");
  git(["mv", "c", "renamed c"], dir);
  expect(await status(dir)).toMatchObject({
    head: gitOutput(["rev-parse", "HEAD"], dir),
    branch: "main",
    detached: false,
    ahead: 1,
    behind: 1,
    dirty: 3,
    conflicts: 0
  });
});

it("reads a branch with no commits yet as that branch, with no checked-out commit", async () => {
  const dir = repo();
  git(["checkout", "-q", "--orphan", "fresh"], dir);
  git(["rm", "-q", "-r", "--cached", "."], dir);
  expect(await status(dir)).toMatchObject({ head: null, branch: "fresh", detached: false });
});

it("reports a merge stopped by conflicts, with its unmerged files", async () => {
  const dir = repo();
  git(["checkout", "-q", "-b", "clash"], dir);
  commit(dir, "f", "theirs\n");
  commit(dir, "g", "theirs\n");
  git(["checkout", "-q", "main"], dir);
  commit(dir, "f", "ours\n");
  commit(dir, "g", "ours\n");
  expect(() => git(["merge", "-q", "clash"], dir)).toThrow();
  const before = snapshot(dir);
  expect(await status(dir)).toMatchObject({ operation: "merge", conflicts: 2, dirty: 2 });
  expect(snapshot(dir)).toStrictEqual(before);
});

it("reports a rebase, a cherry-pick and a bisect stopped partway", async () => {
  const dir = repo();
  git(["checkout", "-q", "-b", "topic"], dir);
  commit(dir, "f", "topic\n");
  git(["checkout", "-q", "main"], dir);
  commit(dir, "f", "main\n");
  expect(() => git(["cherry-pick", "topic"], dir)).toThrow();
  expect((await status(dir)).operation).toBe("cherry-pick");
  git(["cherry-pick", "--abort"], dir);
  git(["checkout", "-q", "topic"], dir);
  expect(() => git(["rebase", "main"], dir)).toThrow();
  expect((await status(dir)).operation).toBe("rebase");
  git(["rebase", "--abort"], dir);
  git(["bisect", "start", "main", "main~1"], dir);
  expect(await status(dir)).toMatchObject({ operation: "bisect", conflicts: 0 });
  git(["bisect", "reset"], dir);
  expect((await status(dir)).operation).toBeNull();
});

it("reports the Git directory that a repository's worktrees share", async () => {
  const dir = repo();
  const linked = path.join(repo(), "linked");
  git(["worktree", "add", "-q", "-b", "feature", linked], dir);
  const nested = path.join(dir, "nested");
  git(["init", "-q", nested], dir);
  const common = (await loadWorkspace([dir, linked, nested], "git")).map((entry) => [
    entry.path,
    entry.common
  ]);
  const shared = normalizeRepoPath(path.join(dir, ".git"));
  expect(Object.fromEntries(common)).toStrictEqual({
    [normalizeRepoPath(dir)]: shared,
    [normalizeRepoPath(linked)]: shared,
    [normalizeRepoPath(nested)]: normalizeRepoPath(path.join(nested, ".git"))
  });
});

it("counts stashes", async () => {
  const dir = repo();
  for (const content of ["one", "two", "three"]) {
    fs.writeFileSync(path.join(dir, "f"), content);
    git(["stash", "push", "-q", "-m", content], dir);
  }
  expect((await status(dir)).stashes).toBe(3);
  git(["stash", "drop", "-q"], dir);
  expect(await status(dir)).toMatchObject({ stashes: 2, dirty: 0 });
});

it("reports a detached HEAD, which has no branch and no upstream", async () => {
  const dir = clone();
  git(["checkout", "-q", "--detach"], dir);
  expect(await status(dir)).toMatchObject({ detached: true, branch: "", upstream: null });
});

it("reports a branch without an upstream in a repository with a remote", async () => {
  const dir = clone();
  git(["checkout", "-q", "-b", "local-only"], dir);
  commit(dir, "f", "unpublished\n");
  expect(await status(dir)).toMatchObject({
    branch: "local-only",
    upstream: null,
    remotes: 1,
    ahead: 0,
    aheadBranches: 0
  });
});

it("counts the other branches ahead of their upstream, but not the checked-out one", async () => {
  const dir = clone();
  commit(dir, "f", "main ahead\n");
  for (const name of ["one", "two", "level"]) {
    git(["branch", "-q", "--track", name, "origin/main"], dir);
  }
  for (const name of ["one", "two"]) {
    git(["checkout", "-q", name], dir);
    commit(dir, "f", `${name} ahead\n`);
  }
  // A branch without an upstream is unpublished, not ahead.
  git(["checkout", "-q", "-b", "untracked"], dir);
  git(["checkout", "-q", "main"], dir);
  expect(await status(dir)).toMatchObject({ ahead: 1, aheadBranches: 2 });
});

it("reports when the repository last fetched", async () => {
  const dir = clone();
  const now = Math.floor(Date.now() / 1000);
  git(["fetch", "-q", "origin"], dir);
  const fetched = (await status(dir)).fetched!;
  expect(Math.abs(fetched - now)).toBeLessThan(60);
  const threeDaysAgo = new Date((now - 3 * 86_400) * 1000);
  fs.utimesSync(path.join(dir, ".git", "FETCH_HEAD"), threeDaysAgo, threeDaysAgo);
  expect((await status(dir)).fetched).toBe(now - 3 * 86_400);
});

it("reports for a linked worktree the fetch that was run in another worktree", async () => {
  const dir = clone();
  const linked = dir + "-linked";
  git(["worktree", "add", "-q", "-b", "side", linked], dir);
  try {
    // Never fetched there, and never anywhere: nothing to report.
    fs.rmSync(path.join(dir, ".git", "FETCH_HEAD"), { force: true });
    expect((await status(linked)).fetched).toBeNull();

    // A fetch brings the remote-tracking branches up to date for every worktree, but Git
    // notes it only in the Git directory of the worktree it ran in.
    const now = Math.floor(Date.now() / 1000);
    git(["fetch", "-q", "origin"], dir);
    expect(Math.abs((await status(linked)).fetched! - now)).toBeLessThan(60);
  } finally {
    fs.rmSync(linked, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

it("leaves every repository untouched while it reads them", async () => {
  const [stashed, detached] = [clone(), clone()];
  git(["checkout", "-q", "--detach"], detached);
  fs.writeFileSync(path.join(stashed, "f"), "stashed");
  git(["stash", "push", "-q"], stashed);
  fs.writeFileSync(path.join(stashed, "new"), "untracked");
  const before = [stashed, detached].map(snapshot);
  await loadWorkspace([stashed, detached], "git");
  expect([stashed, detached].map(snapshot)).toStrictEqual(before);
});

/**
 * `loadWorkspace` afresh, over a client factory that tells `onClient` each repository it is asked
 * for, and whose clients pass each command to `onRaw` before running it.
 */
async function watchedLoad(
  onClient: (repo: string) => void,
  onRaw: (repo: string, command: string[]) => Promise<void> | void = () => {}
) {
  vi.resetModules();
  vi.doMock("@/backend/gitClient", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/backend/gitClient")>();
    return {
      ...actual,
      gitClientFactory: (...args: Parameters<typeof actual.gitClientFactory>) => {
        onClient(args[0]);
        const factory = actual.gitClientFactory(...args);
        const client = factory.getInstance();
        const raw = client.raw.bind(client);
        client.raw = (async (command: string[]) => {
          await onRaw(args[0], command);
          return raw(command);
        }) as typeof client.raw;
        return { ...factory, getInstance: () => client };
      }
    };
  });
  try {
    return (await import("@/backend/queries/workspace")).loadWorkspace;
  } finally {
    vi.doUnmock("@/backend/gitClient");
    vi.resetModules();
  }
}

it("stops when cancelled partway, without starting the next repositories", async () => {
  const repos = Array.from({ length: 9 }, repo);
  const controller = new AbortController();
  const visited: string[] = [];
  // Cancelled once eight repositories are being read, as many as are read at once.
  const cancellable = await watchedLoad((folder) => {
    visited.push(folder);
    if (visited.length === 8) {
      controller.abort();
    }
  });
  await expect(cancellable(repos, "git", controller.signal)).rejects.toThrow();
  // The ninth would have been read once one of the first eight was done.
  expect(visited).toStrictEqual(repos.slice(0, 8).map(normalizeRepoPath));
});

it("reads the next repository as soon as one is done, while a slow one is still read", async () => {
  const repos = Array.from({ length: 12 }, repo);
  const slow = normalizeRepoPath(repos[0]!);
  const visited: string[] = [];
  let release = () => {};
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  const load = await watchedLoad(
    (folder) => visited.push(folder),
    (folder) => (folder === slow ? held : undefined)
  );
  const loaded = load(repos, "git");
  await vi.waitFor(() => expect(visited).toHaveLength(repos.length), { timeout: 20000 });
  release();
  const entries = await loaded;
  expect(entries.map((entry) => entry.path)).toStrictEqual(
    repos.map(normalizeRepoPath).toSorted((a, b) => a.localeCompare(b))
  );
  expect(entries.every((entry) => entry.initialized && entry.error === null)).toBe(true);
});

it("reads the commits of submodules without listing the files of the whole tree", async () => {
  const dir = repo();
  const [one, two] = ["1", "2"].map((digit) => digit.repeat(40));
  const place = (file: string, commitHash: string) =>
    git(["update-index", "--add", "--cacheinfo", `160000,${commitHash},${file}`], dir);
  const read = async () => {
    const client = createGit(dir, "git");
    const raw = vi.spyOn(client, "raw");
    const links = await submoduleLinks(client);
    const trees = raw.mock.calls
      .map(([args]) => args as unknown as string[])
      .filter(([command]) => command === "ls-tree");
    return { links, trees };
  };
  // Nothing here is a submodule, whatever the names say.
  commit(dir, "160000 file", "one\n");
  expect(await read()).toEqual({ links: [], trees: [] });

  place("changed", one!);
  place("gone", one!);
  place("dir/same [ab]", one!);
  git(["commit", "-q", "-m", "submodules"], dir);
  place("changed", two!);
  place("added é", two!);
  place("dir/deeper", two!);
  git(["update-index", "--force-remove", "gone"], dir);
  const { links, trees } = await read();
  expect(links.toSorted((a, b) => (a.path < b.path ? -1 : 1))).toEqual([
    { path: "added é", recorded: two, committed: null },
    { path: "changed", recorded: two, committed: one },
    { path: "dir/deeper", recorded: two, committed: null },
    { path: "dir/same [ab]", recorded: one, committed: one }
  ]);
  expect(trees).toHaveLength(1);
  expect(trees[0]).not.toContain("-r");
});

it("reads the submodules of a repository without a commit, and those in a merge conflict not", async () => {
  const dir = repo();
  git(["checkout", "-q", "--orphan", "fresh"], dir);
  const hash = "1".repeat(40);
  git(["update-index", "--add", "--cacheinfo", `160000,${hash},mod`], dir);
  execFileSync("git", ["update-index", "--index-info"], {
    cwd: dir,
    input: [1, 2, 3].map((stage) => `160000 ${hash} ${stage}\tclash\n`).join("")
  });
  expect(await submoduleLinks(createGit(dir, "git"))).toEqual([
    { path: "mod", recorded: hash, committed: null }
  ]);
});

it("reads more submodules than one command line can name", async () => {
  const dir = repo();
  const hash = "1".repeat(40);
  const names = Array.from({ length: 250 }, (_, i) => `mod-${String(i).padStart(3, "0")}`);
  execFileSync("git", ["update-index", "--add", "--index-info"], {
    cwd: dir,
    input: names.map((name) => `160000 ${hash} 0\t${name}\n`).join("")
  });
  git(["commit", "-q", "-m", "submodules"], dir);
  expect(await submoduleLinks(createGit(dir, "git"))).toEqual(
    names.map((name) => ({ path: name, recorded: hash, committed: hash }))
  );
});
