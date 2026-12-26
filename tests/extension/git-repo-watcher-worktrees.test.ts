import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadRepositoryState } from "@/backend/queries/repository";
import { isRepoWithinPath } from "@/backend/utils/repoPath";
import { selectWatchedRepo, watchGitRepo } from "@/extension/watchers/git-repo.watcher";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

type Handler = (uri: { fsPath: string }) => void;
type Kind = "create" | "change" | "delete";
const mocks = vi.hoisted(() => ({
  notify: vi.fn(),
  watchers: [] as ({ base: string } & Record<"create" | "change" | "delete", Handler>)[]
}));
vi.mock("vscode", () => ({
  workspace: {
    createFileSystemWatcher: ({ base }: { base: string }) => {
      const watcher = { base } as (typeof mocks.watchers)[number];
      mocks.watchers.push(watcher);
      return {
        onDidChange: (handler: Handler) => (watcher.change = handler),
        onDidCreate: (handler: Handler) => (watcher.create = handler),
        onDidDelete: (handler: Handler) => (watcher.delete = handler),
        dispose: () => mocks.watchers.splice(mocks.watchers.indexOf(watcher), 1)
      };
    }
  },
  RelativePattern: class {
    constructor(
      public base: string,
      public pattern: string
    ) {}
  }
}));
vi.mock("@/extension/rpc/rpc-notify", () => ({ rpcNotify: { notify: mocks.notify } }));
vi.mock("@/extension/util/logger", () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));

const supportsReftable = (() => {
  const [major = 0, minor = 0] = gitOutput(["--version"], process.cwd())
    .replace(/^git version /, "")
    .split(".")
    .map(Number);
  return major > 2 || (major === 2 && minor >= 45);
})();

let lifetime: ReturnType<typeof watchGitRepo>;
let dirs: string[];
beforeEach(() => {
  dirs = [];
  vi.clearAllMocks();
  lifetime = watchGitRepo();
});
afterEach(() => {
  lifetime.dispose();
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** A repository with the branches `one`, `two` and `three`, and a worktree on `one` beside it. */
function withWorktree(main = makeRepo()) {
  const linked = `${main}-linked`;
  const extra = `${main}-extra`;
  dirs.push(main, linked, extra);
  for (const branch of ["one", "two", "three"]) {
    git(["branch", branch], main);
  }
  git(["worktree", "add", "-q", linked, "one"], main);
  return { main, linked, extra };
}

/** Every file and folder below `root`, with what tells a rewritten one from the one before. */
function snapshot(root: string) {
  const entries = new Map<string, string>();
  for (const entry of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    const { mtimeNs, ino } = fs.statSync(file, { bigint: true });
    // A folder counts by being there; its times change with everything inside it.
    entries.set(file, entry.isDirectory() ? "folder" : `${mtimeNs} ${ino}`);
  }
  return entries;
}

/**
 * Run Git in `cwd`, as in a terminal, and report what it changed in `main`'s Git directory as
 * VS Code does: a deleted folder is reported alone, without what was in it.
 */
async function inTerminal(main: string, args: string[], cwd: string) {
  const gitDir = fs.realpathSync.native(path.join(main, ".git"));
  const before = snapshot(gitDir);
  await new Promise((resolve) => setTimeout(resolve, 20));
  git(args, cwd);
  const after = snapshot(gitDir);
  const events: [Kind, string][] = [];
  for (const file of new Set([...before.keys(), ...after.keys()])) {
    if (!after.has(file)) {
      const parent = path.dirname(file);
      if (parent === gitDir || after.has(parent)) {
        events.push(["delete", file]);
      }
    } else if (before.get(file) !== after.get(file)) {
      events.push([before.has(file) ? "change" : "create", file]);
    }
  }
  expect(events).not.toEqual([]);
  for (const [kind, file] of events) {
    for (const watcher of mocks.watchers.filter(({ base }) => isRepoWithinPath(file, base))) {
      watcher[kind]({ fsPath: file });
    }
  }
  await new Promise((resolve) => setTimeout(resolve, 500));
}

/** Show `repo` and wait until its Git directories are watched, `count` watchers in all. */
async function show(repo: string, count: number) {
  selectWatchedRepo(repo, "git");
  await vi.waitFor(() => expect(mocks.watchers).toHaveLength(count), { timeout: 10_000 });
}

/** What the graph's worktree badges and the Branches pane are drawn from. */
const worktrees = async (repo: string) =>
  (await loadRepositoryState(createGit(repo, "git"))).worktrees;

describe("another worktree of the repository", () => {
  it.each<[string, (repo: ReturnType<typeof withWorktree>) => [string[], string]]>([
    ["switches branch", ({ linked }) => [["switch", "-q", "two"], linked]],
    [
      "is added on an existing branch",
      ({ main, extra }) => [["worktree", "add", extra, "three"], main]
    ],
    // Git deletes the folder of the worktrees with the last of them.
    ["is removed", ({ main, linked }) => [["worktree", "remove", linked], main]],
    ["is locked", ({ main, linked }) => [["worktree", "lock", linked], main]]
  ])("refreshes the main worktree's graph when it %s", async (_name, command) => {
    const repo = withWorktree();
    await show(repo.main, 2);
    const before = await worktrees(repo.main);
    await inTerminal(repo.main, ...command(repo));
    expect(await worktrees(repo.main)).not.toEqual(before);
    expect(mocks.notify.mock.calls).toEqual([["repo.updated", { path: repo.main }]]);
  });

  it("refreshes a linked worktree's graph when the main one switches", async () => {
    const { main, linked } = withWorktree();
    await show(linked, 3);
    const before = await worktrees(linked);
    await inTerminal(main, ["switch", "-q", "three"], main);
    expect(await worktrees(linked)).not.toEqual(before);
    expect(mocks.notify.mock.calls).toEqual([["repo.updated", { path: linked }]]);
  });

  it("refreshes nothing for a file staged there, which the graph does not show", async () => {
    const { main, linked } = withWorktree();
    await show(main, 2);
    fs.writeFileSync(path.join(linked, "staged.txt"), "staged");
    await inTerminal(main, ["add", "staged.txt"], linked);
    expect(mocks.notify).not.toHaveBeenCalled();
  });
});

it("refreshes for a commit made inside a submodule, which the Workspace pane compares", async () => {
  const child = makeRepo();
  const main = makeRepo();
  dirs.push(child, main);
  git(["-c", "protocol.file.allow=always", "submodule", "-q", "add", child, "module"], main);
  git(["commit", "-q", "-m", "add the submodule"], main);
  await show(main, 2);
  const module = path.join(main, "module");
  await inTerminal(
    main,
    ["-c", "user.name=T", "-c", "user.email=t@t.com", "commit", "--allow-empty", "-qm", "inside"],
    module
  );
  expect(mocks.notify.mock.calls).toEqual([["repo.updated", { path: main }]]);
});

describe.skipIf(!supportsReftable)("a repository that keeps its refs as reftables", () => {
  function reftableRepo() {
    const template = makeRepo();
    const main = `${template}-reftable`;
    dirs.push(template);
    git(["clone", "-q", "--ref-format=reftable", template, main], template);
    git(["config", "user.name", "T"], main);
    git(["config", "user.email", "t@t.com"], main);
    return withWorktree(main);
  }

  it.each([
    ["a branch is made", ["branch", "new"]],
    ["a tag is made", ["tag", "v1"]],
    ["the branch moves without the index", ["reset", "-q", "--soft", "HEAD"]],
    ["a remote branch moves", ["update-ref", "refs/remotes/origin/new", "HEAD"]]
  ])("refreshes when %s", async (_name, args) => {
    const { main } = reftableRepo();
    await show(main, 2);
    await inTerminal(main, args, main);
    expect(mocks.notify.mock.calls).toEqual([["repo.updated", { path: main }]]);
  });

  it("refreshes when another worktree switches", async () => {
    const { main, linked } = reftableRepo();
    await show(main, 2);
    await inTerminal(main, ["switch", "-q", "two"], linked);
    expect(mocks.notify.mock.calls).toEqual([["repo.updated", { path: main }]]);
  });
});
