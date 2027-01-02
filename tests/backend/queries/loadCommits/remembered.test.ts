import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadCommits } from "@/backend/queries/loadCommits";
import * as runGit from "@/backend/utils/runGit";

import {
  commit,
  defaults,
  git,
  type GraphInput,
  identify,
  recordingGit,
  repoA,
  repoC,
  repoI,
  useTempDirs
} from "@tests/backend/queries/loadCommits/fixtures";
import { knowsReftable } from "@tests/backend/sandbox";

vi.mock(import("@/backend/utils/runGit"), { spy: true });

const tempDir = useTempDirs();
const posix = process.platform !== "win32";

const history: GraphInput = { ...defaults, showUncommittedChanges: false };

/** How often Git was asked for the history, and for the commits that may be signed. */
const reads = () => ({
  log: vi.mocked(runGit.readGit).mock.calls.filter(([, args]) => args.includes("log")).length,
  objects: vi.mocked(runGit.readBytesWithInput).mock.calls.length
});
beforeEach(() => {
  vi.mocked(runGit.readGit).mockClear();
  vi.mocked(runGit.readBytesWithInput).mockClear();
});

/** The graph as each request loads it, with a client of its own. */
const load = (repo: string, input: Partial<GraphInput> = {}, gitPath = "git") =>
  loadCommits(createGit(repo, gitPath), { ...history, ...input });

/** The same graph read from Git: nothing is remembered while this is set, even to its default. */
async function fresh(repo: string, input: Partial<GraphInput> = {}) {
  vi.stubEnv("GIT_REPLACE_REF_BASE", "refs/replace/");
  try {
    return await load(repo, input);
  } finally {
    vi.stubEnv("GIT_REPLACE_REF_BASE", undefined);
  }
}

/**
 * Load the graph, which must read the history again, and check it against a fresh read. Returns
 * the rows.
 */
async function rereads(repo: string, what: string, input: Partial<GraphInput> = {}) {
  const before = reads().log;
  const result = await load(repo, input);
  expect(reads().log - before, what).toBe(1);
  expect(result, what).toEqual(await fresh(repo, input));
  // What was just read is remembered in turn, unless commits are replaced.
  return result.commits.map((entry) => entry.hash);
}

/** Load the graph without a read of the history, and check it against a fresh read. */
async function remembers(repo: string, what: string, input: Partial<GraphInput> = {}) {
  const before = reads();
  const result = await load(repo, input);
  expect(reads(), what).toEqual(before);
  expect(result, what).toEqual(await fresh(repo, input));
}

describe.each([
  ["files", []],
  ["a reftable", ["--ref-format=reftable"]]
] as const)("the last page, with refs in %s", (kind, options) => {
  const supported = kind === "files" || knowsReftable;

  /** `main` with three commits, `side` with one of its own, and an annotated tag on the root. */
  function repository() {
    const repo = tempDir();
    git(repo, ["init", "-q", "-b", "main", ...options]);
    identify(repo);
    const root = commit(repo, "root", 1_700_000_000);
    commit(repo, "one", 1_700_000_100);
    const two = commit(repo, "two", 1_700_000_200);
    git(repo, ["tag", "-a", "v0", "-m", "zero", root]);
    git(repo, ["checkout", "-q", "-b", "side", root]);
    const side = commit(repo, "side", 1_700_000_300);
    git(repo, ["checkout", "-q", "main"]);
    return { repo, root, two, side };
  }

  it.runIf(supported)("is shown again without reading the history", async () => {
    const { repo } = repository();
    const first = await load(repo);
    expect(reads()).toEqual({ log: 1, objects: 1 });
    await remembers(repo, "again");
    // The caller may do as it likes with the rows.
    first.commits[0]!.refs.length = 0;
    first.commits[0]!.parentHashes.length = 0;
    first.commits[0]!.message = "changed";
    first.commits.length = 1;
    await remembers(repo, "after the caller changed its rows");

    fs.writeFileSync(path.join(repo, "untracked"), "");
    const before = reads();
    const dirty = await load(repo, { showUncommittedChanges: true });
    expect(reads()).toEqual(before);
    expect(dirty.uncommittedChanges).toBe(1);

    // Neither a stash nor the Safety Net's backups are in the graph.
    git(repo, ["add", "."]);
    git(repo, ["stash"]);
    git(repo, ["update-ref", "refs/branchwise/backup/1/main", "HEAD~1"]);
    await remembers(repo, "after a stash and a backup");
    // Nor does a new name for a commit that others lead to change the rows.
    git(repo, ["branch", "same", "side"]);
    await remembers(repo, "after a branch at a commit that has one");
  });

  it.runIf(supported)("is read again when a ref moves, appears or goes", async () => {
    const { repo, root, two, side } = repository();
    await load(repo);
    const three = commit(repo, "three", 1_700_000_400);
    expect(await rereads(repo, "a commit")).toContain(three);
    git(repo, ["reset", "-q", "--soft", "HEAD~1"]);
    expect(await rereads(repo, "a reset")).not.toContain(three);
    git(repo, ["tag", "kept", three]);
    expect(await rereads(repo, "a tag")).toContain(three);
    git(repo, ["tag", "-d", "kept"]);
    expect(await rereads(repo, "a tag deleted")).not.toContain(three);
    git(repo, ["update-ref", "refs/remotes/origin/main", three]);
    expect(await rereads(repo, "a remote branch")).toContain(three);
    git(repo, ["update-ref", "-d", "refs/remotes/origin/main"]);
    await rereads(repo, "a remote branch deleted");
    git(repo, ["branch", "-D", "side"]);
    expect(await rereads(repo, "a branch deleted")).not.toContain(side);
    git(repo, ["checkout", "-q", "--detach", side]);
    expect(await rereads(repo, "a detached HEAD")).toContain(side);
    git(repo, ["checkout", "-q", "--detach", root]);
    expect(await rereads(repo, "HEAD moved")).not.toContain(side);
    git(repo, ["checkout", "-q", "main"]);
    await remembers(repo, "HEAD on a commit that main has");
    expect(git(repo, ["rev-parse", "HEAD"])).toBe(two);
  });

  it.runIf(supported)("is read again when commits get other parents", async () => {
    const { repo, two } = repository();
    expect(await rereads(repo, "at first")).toHaveLength(4);

    git(repo, ["replace", "--graft", two]);
    expect(await rereads(repo, "a commit replaced")).toHaveLength(3);
    expect(
      await rereads(repo, "without remote branches", { showRemoteBranches: false })
    ).toHaveLength(3);
    // Whether refs replace commits is a setting as well, so nothing is remembered with any.
    git(repo, ["config", "core.useReplaceRefs", "false"]);
    expect(await rereads(repo, "replacements ignored")).toHaveLength(4);
    git(repo, ["config", "core.useReplaceRefs", "true"]);
    expect(await rereads(repo, "replacements heeded")).toHaveLength(3);
    git(repo, ["replace", "-d", two]);
    // The page from before the replacement still fits.
    await remembers(repo, "the replacement deleted");

    const grafts = path.join(repo, ".git", "info", "grafts");
    fs.mkdirSync(path.dirname(grafts), { recursive: true });
    fs.writeFileSync(grafts, `${two}\n`);
    expect(await rereads(repo, "a grafts file")).toHaveLength(3);
    fs.rmSync(grafts);
    expect(await rereads(repo, "the grafts file deleted")).toHaveLength(4);
  });

  it.runIf(supported)("is read again when a shallow history grows, in every worktree", async () => {
    const { repo: source } = repository();
    const repo = tempDir();
    git(repo, [
      "clone",
      "-q",
      ...options,
      "--depth=1",
      "--no-single-branch",
      pathToFileURL(source).href,
      "."
    ]);
    identify(repo);
    const linked = path.join(tempDir(), "linked");
    git(repo, ["worktree", "add", "-q", "--detach", linked]);
    // A shallow clone has the newest commit of each branch and the tag's.
    for (const folder of [repo, linked]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await rereads(folder, "shallow")).toHaveLength(3);
      // eslint-disable-next-line no-await-in-loop
      await remembers(folder, "shallow, again");
    }
    git(repo, ["fetch", "-q", "--unshallow"]);
    for (const folder of [repo, linked]) {
      // eslint-disable-next-line no-await-in-loop
      expect(await rereads(folder, "whole")).toHaveLength(4);
    }
    const tip = commit(repo, "in the main worktree", 1_700_000_500);
    expect(await rereads(linked, "a commit in another worktree")).toContain(tip);
    const here = commit(linked, "in this worktree", 1_700_000_600);
    expect(await rereads(linked, "a commit on this worktree's HEAD")).toContain(here);
    expect(await rereads(repo, "the other worktree's commit")).not.toContain(here);
  });

  it.runIf(supported)("is read again when the graph is asked for something else", async () => {
    const { repo, side } = repository();
    git(repo, ["remote", "add", "origin", "https://example.invalid/repo.git"]);
    git(repo, ["update-ref", "refs/remotes/origin/bot/x", side]);
    git(repo, ["branch", "-D", "side"]);
    await load(repo);
    for (const input of [
      { maxCommits: 2 },
      { maxCommits: 3 },
      { dateType: "Commit Date" },
      { hiddenRemotes: ["origin"] },
      { hiddenBranchPatterns: ["bot/*"], maxCommits: 9 },
      { showRemoteBranches: false, maxCommits: 8 },
      { branchName: "remotes/origin/bot/x" },
      { branchName: "main" }
    ] satisfies Partial<GraphInput>[]) {
      // eslint-disable-next-line no-await-in-loop
      await rereads(repo, JSON.stringify(input), input);
      // eslint-disable-next-line no-await-in-loop
      await remembers(repo, JSON.stringify(input), input);
    }
    git(repo, ["checkout", "-q", "-B", "main", "HEAD~1"]);
    await rereads(repo, "the chosen branch moved", { branchName: "main" });
  });
});

describe("the last page of a repository", () => {
  it("is not kept from a read that failed", async () => {
    const { repo } = repoI(tempDir());
    await expect(load(repo, { branchName: "later" })).rejects.toThrow("refs/heads/later");
    git(repo, ["branch", "later"]);
    expect(await rereads(repo, "the branch was made", { branchName: "later" })).toHaveLength(1);
    git(repo, ["branch", "-D", "later"]);
    await expect(load(repo, { branchName: "later" })).rejects.toThrow("refs/heads/later");
  });

  it("is read again when the submodule's Git directory moves and its history then grows", async () => {
    const { repo: source } = repoA(tempDir());
    const { repo: parent } = repoI(tempDir());
    const mod = path.join(parent, "mod");
    git(parent, ["clone", "-q", "--depth=1", pathToFileURL(source).href, mod]);
    git(parent, ["-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "mod"]);
    expect(await rereads(mod, "shallow", { branchName: "main" })).toHaveLength(1);
    git(parent, ["submodule", "absorbgitdirs"]);
    expect(fs.statSync(path.join(mod, ".git")).isFile()).toBe(true);
    await remembers(mod, "moved", { branchName: "main" });
    git(mod, ["fetch", "-q", "--unshallow", pathToFileURL(source).href]);
    expect(await rereads(mod, "whole", { branchName: "main" })).toHaveLength(2);
  });

  it("is kept for a bare repository, whose history can grow as well", async () => {
    const { repo: source } = repoA(tempDir());
    const bare = tempDir();
    git(bare, ["clone", "-q", "--bare", "--depth=1", pathToFileURL(source).href, "."]);
    const input = { branchName: "main" };
    expect(await rereads(bare, "shallow", input)).toHaveLength(1);
    await remembers(bare, "shallow, again", input);
    git(bare, ["fetch", "-q", "--unshallow"]);
    expect(await rereads(bare, "whole", input)).toHaveLength(2);
  });

  /**
   * A Git executable that runs `before` in the repository right before it starts its first `log`,
   * and `after` once that has ended, as another program would while the graph loads.
   */
  function interruptedGit(before: string, after = ":") {
    const dir = tempDir();
    const { gitPath } = recordingGit(dir);
    const script = path.join(dir, "interrupted");
    const once = path.join(dir, "done");
    fs.writeFileSync(
      script,
      `#!/bin/sh\ncase " $* " in *" log "*) if [ ! -e '${once}' ]; then : > '${once}'\n` +
        `${before}\n'${gitPath}' "$@"\nstatus=$?\n${after}\nexit $status\nfi;; esac\n` +
        `exec '${gitPath}' "$@"\n`,
      { mode: 0o755 }
    );
    return script;
  }

  it.runIf(posix)("fits its labels when a branch moves away and back while Git reads", async () => {
    const { repo, I, S } = repoA(tempDir());
    git(repo, ["checkout", "-q", "--detach", I]);
    git(repo, ["tag", "-d", "v1"]);
    const moved = interruptedGit(`git update-ref refs/heads/main ${I}`);
    const during = await load(repo, {}, moved);
    expect(during.commits.map((entry) => entry.hash)).toEqual([S, I]);
    expect(during.commits[0]!.refs).toEqual([{ hash: S, name: "main", type: "head" }]);
    expect(await rereads(repo, "after the move")).toEqual([I]);
    git(repo, ["update-ref", "refs/heads/main", S]);
    expect(await rereads(repo, "after the way back")).toEqual([S, I]);
  });

  it.runIf(posix)("leaves out a replacement made while Git reads, and shows it next", async () => {
    const { repo, I, S } = repoA(tempDir());
    const replacing = interruptedGit(`git replace --graft ${S}`);
    const during = await load(repo, {}, replacing);
    expect(during.commits.map((entry) => entry.parentHashes)).toEqual([[I], []]);
    await rereads(repo, "with the replacement");
    git(repo, ["replace", "-d", S]);
    expect(await load(repo, {}, replacing)).toEqual(await fresh(repo));
  });

  it.runIf(posix)("is not kept when the shallow history changes while Git reads", async () => {
    const { repo: source, S } = repoA(tempDir());
    const { repo } = repoC(source, tempDir());
    const shallow = path.join(repo, ".git", "shallow");
    // The commit itself keeps its parent, so either answer is right while the file changes.
    const cutting = interruptedGit(`printf '%s\\n' ${S} > '${shallow}'`);
    await load(repo, { branchName: "main" }, cutting);
    fs.rmSync(shallow);
    expect((await load(repo, { branchName: "main" }, cutting)).commits).toHaveLength(3);
    expect(reads().log).toBe(2);
  });

  it.runIf(posix)("is not kept when it changes and changes back while Git reads", async () => {
    const { repo: source } = repoA(tempDir());
    const repo = tempDir();
    git(repo, ["clone", "-q", "--depth=1", pathToFileURL(source).href, "."]);
    git(repo, ["fetch", "-q", "--depth=1", "origin", "refs/tags/v0:refs/tags/v0"]);
    const shallow = path.join(repo, ".git", "shallow");
    const copy = path.join(tempDir(), "shallow");
    fs.copyFileSync(shallow, copy);
    const passing = interruptedGit(`rm '${shallow}'`, `cat '${copy}' > '${shallow}'`);
    const input = { branchName: "main" };
    expect((await load(repo, input, passing)).commits).toHaveLength(2);
    expect((await load(repo, input, passing)).commits).toHaveLength(1);
  });
});
