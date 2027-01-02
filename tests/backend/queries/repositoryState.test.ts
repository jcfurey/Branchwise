import * as cp from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { createGit } from "@/backend/gitClient";
import { readOperationMarkers } from "@/backend/queries/operation";
import { loadRepositoryState } from "@/backend/queries/repository";

import { git, makeRepo } from "@tests/backend/helpers";
import { knowsReftable } from "@tests/backend/sandbox";

let repo: string;

beforeAll(() => {
  repo = makeRepo();
  git(["branch", "feature"], repo);
  git(["tag", "light"], repo);
  git(["tag", "-a", "annotated", "-m", "note"], repo);
  git(["update-ref", "refs/remotes/mirror/main", "HEAD"], repo);
  git(["symbolic-ref", "refs/remotes/mirror/HEAD", "refs/remotes/mirror/main"], repo);
});

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

it("reports the commit behind every branch, remote branch and tag", async () => {
  const head = cp.execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();
  const state = await loadRepositoryState(createGit(repo, "git"));
  expect(state.branches.map((branch) => [branch.name, branch.hash])).toEqual([
    ["feature", head],
    ["main", head]
  ]);
  // The symbolic mirror/HEAD is not a branch. An annotated tag reports its commit.
  expect(state.remoteBranches).toEqual([{ name: "mirror/main", hash: head }]);
  expect(state.tags).toEqual([
    { name: "annotated", hash: head },
    { name: "light", hash: head }
  ]);
});

it("names each remote's default branch from its HEAD, when the remote has one", async () => {
  const other = makeRepo();
  try {
    for (const name of ["origin", "team/lab", "bare"]) {
      git(["remote", "add", name, `https://example.com/${name}.git`], other);
    }
    git(["update-ref", "refs/remotes/origin/develop", "HEAD"], other);
    git(["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop"], other);
    git(["update-ref", "refs/remotes/team/lab/release/2", "HEAD"], other);
    git(["symbolic-ref", "refs/remotes/team/lab/HEAD", "refs/remotes/team/lab/release/2"], other);
    const state = await loadRepositoryState(createGit(other, "git"));
    expect(state.remotes.map(({ name, defaultBranch }) => ({ name, defaultBranch }))).toEqual([
      { name: "bare", defaultBranch: undefined },
      { name: "origin", defaultBranch: "develop" },
      { name: "team/lab", defaultBranch: "release/2" }
    ]);
    // A remote without a HEAD gets no field at all.
    expect(Object.hasOwn(state.remotes[0]!, "defaultBranch")).toBe(false);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("dates each branch by its last commit and says whether HEAD contains it", async () => {
  const other = makeRepo();
  try {
    const env = { ...process.env, GIT_COMMITTER_DATE: "@1700000000 +0000" };
    cp.execFileSync("git", ["checkout", "-q", "-b", "ahead"], { cwd: other });
    cp.execFileSync("git", ["commit", "-q", "--allow-empty", "-m", "ahead"], { cwd: other, env });
    git(["checkout", "-q", "main"], other);
    git(["branch", "behind"], other);
    const state = await loadRepositoryState(createGit(other, "git"));
    const byName = new Map(state.branches.map((branch) => [branch.name, branch]));
    expect(byName.get("ahead")).toMatchObject({ date: 1700000000, merged: false });
    expect(byName.get("behind")).toMatchObject({ merged: true });
    expect(byName.get("main")).toMatchObject({ merged: true });
    expect(byName.get("main")!.date).toBeGreaterThan(0);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("counts the paths with staged changes, not unstaged or untracked ones", async () => {
  expect((await loadRepositoryState(createGit(repo, "git"))).staged).toBe(0);
  fs.writeFileSync(`${repo}/f`, "staged");
  git(["add", "f"], repo);
  fs.writeFileSync(`${repo}/f`, "and unstaged");
  fs.writeFileSync(`${repo}/new`, "untracked");
  try {
    expect((await loadRepositoryState(createGit(repo, "git"))).staged).toBe(1);
  } finally {
    git(["reset", "-q", "--hard"], repo);
    fs.rmSync(`${repo}/new`);
  }
});

it("counts a staged submodule commit, whatever else a submodule holds", async () => {
  const parent = makeRepo();
  const source = makeRepo();
  try {
    for (const name of ["bumped", "dirty"]) {
      git(["-c", "protocol.file.allow=always", "submodule", "add", "-q", source, name], parent);
    }
    git(["config", "--file", ".gitmodules", "submodule.bumped.ignore", "all"], parent);
    git(["add", ".gitmodules"], parent);
    git(["commit", "-q", "-m", "two submodules"], parent);
    const identity = [
      "-c",
      "user.name=T",
      "-c",
      "user.email=t@t.com",
      "-c",
      "commit.gpgsign=false"
    ];
    git([...identity, "commit", "-q", "--allow-empty", "-m", "newer"], `${parent}/bumped`);
    git(["add", "--force", "bumped"], parent);
    fs.writeFileSync(`${parent}/dirty/f`, "changed inside");
    const state = await loadRepositoryState(createGit(parent, "git"));
    expect(state).toMatchObject({ staged: 1, conflicts: [], head: "main" });
  } finally {
    fs.rmSync(parent, { recursive: true, force: true });
    fs.rmSync(source, { recursive: true, force: true });
  }
});

it("reports a cherry-pick stopped before a branch has its first commit", async () => {
  const other = makeRepo();
  try {
    git(["checkout", "-q", "-b", "topic"], other);
    fs.writeFileSync(`${other}/f`, "changed");
    git(["commit", "-q", "-am", "change f"], other);
    git(["checkout", "-q", "--orphan", "fresh"], other);
    git(["rm", "-q", "-r", "-f", "."], other);
    expect(() => git(["cherry-pick", "topic"], other)).toThrow();
    const state = await loadRepositoryState(createGit(other, "git"));
    expect(state).toMatchObject({
      head: "fresh",
      operation: { kind: "cherry-pick" },
      conflicts: ["f"]
    });
    // The first commit ends the operation this one names, so an answer to it no longer fits.
    fs.writeFileSync(`${other}/f`, "resolved");
    git(["add", "f"], other);
    git(["commit", "-q", "-m", "resolved"], other);
    expect((await loadRepositoryState(createGit(other, "git"))).operation).toBeNull();
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

it("gives a remote written with a shorthand the address Git makes of it", async () => {
  const other = makeRepo();
  try {
    git(["config", "url.git@github.com:.insteadOf", "gh:"], other);
    git(["remote", "add", "origin", "gh:owner/repo"], other);
    git(["remote", "set-url", "--add", "origin", "gh:owner/second"], other);
    git(["remote", "add", "plain", "https://example.com/plain.git"], other);
    git(["config", "remote.pushonly.pushurl", "gh:owner/push"], other);
    const { remotes } = await loadRepositoryState(createGit(other, "git"));
    expect(remotes).toEqual([
      {
        name: "origin",
        fetchUrls: ["gh:owner/repo", "gh:owner/second"],
        pushUrls: [],
        resolvedUrl: "git@github.com:owner/repo"
      },
      // An address Git takes as it is written is not repeated.
      { name: "plain", fetchUrls: ["https://example.com/plain.git"], pushUrls: [] },
      expect.objectContaining({ name: "pushonly", fetchUrls: [], pushUrls: ["gh:owner/push"] })
    ]);
  } finally {
    fs.rmSync(other, { recursive: true, force: true });
  }
});

describe.runIf(knowsReftable)("in a reftable repository", () => {
  let main: string;
  let linked: string;
  beforeEach(() => {
    main = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ngg-reftable-")));
    linked = main + "-linked";
    git(["init", "-q", "--ref-format=reftable", "-b", "main"], main);
    for (const [key, value] of [
      ["user.name", "T"],
      ["user.email", "t@t.com"],
      ["commit.gpgsign", "false"]
    ] as const) {
      git(["config", key, value], main);
    }
    for (const text of ["one", "two", "three"]) {
      fs.writeFileSync(`${main}/f`, `${text}\n`);
      git(["add", "f"], main);
      git(["commit", "-q", "-m", text], main);
    }
    git(["worktree", "add", "-q", "-b", "side", linked], main);
  });
  afterEach(() => {
    fs.rmSync(main, { recursive: true, force: true });
    fs.rmSync(linked, { recursive: true, force: true });
  });

  it.each(["cherry-pick", "revert"] as const)(
    "notices a stopped %s of one commit, in the worktree it runs in",
    async (kind) => {
      // The commits before the last one change lines that no longer read that way.
      expect(() => git([kind, "HEAD~1"], main)).toThrow();
      const inMain = await loadRepositoryState(createGit(main, "git"));
      expect(inMain).toMatchObject({ operation: { kind }, conflicts: ["f"] });
      expect((await loadRepositoryState(createGit(linked, "git"))).operation).toBeNull();
      const again = await loadRepositoryState(createGit(main, "git"));
      expect(again.operation).toEqual(inMain.operation);

      git([kind, "--abort"], main);
      expect((await loadRepositoryState(createGit(main, "git"))).operation).toBeNull();

      expect(() => git([kind, "HEAD~1"], linked)).toThrow();
      expect((await loadRepositoryState(createGit(linked, "git"))).operation?.kind).toBe(kind);
      expect((await loadRepositoryState(createGit(main, "git"))).operation).toBeNull();
      // The Safety Net asks from one worktree about another.
      const admin = path.join(main, ".git", "worktrees", path.basename(linked));
      expect((await readOperationMarkers(createGit(main, "git"), admin))?.kind).toBe(kind);
      const common = path.join(main, ".git");
      expect(await readOperationMarkers(createGit(linked, "git"), common)).toBeNull();
    }
  );
});

it.skipIf(process.platform === "win32")(
  "reads every remote's addresses in one process, and skips the untracked files it has no use for",
  async () => {
    const own = makeRepo();
    const bin = fs.mkdtempSync(own + "-bin-");
    try {
      git(["remote", "add", "origin", "https://example.invalid/origin.git"], own);
      git(["remote", "add", "two.dots", "https://example.invalid/first.git"], own);
      git(["remote", "set-url", "--add", "two.dots", "https://example.invalid/second.git"], own);
      git(["remote", "set-url", "--push", "two.dots", "ssh://example.invalid/push.git"], own);
      git(["remote", "add", "backup", "/srv/backup = here.git"], own);
      git(["config", "remote.pushDefault", "backup"], own);
      fs.writeFileSync(`${own}/untracked`, "left alone");
      const { recordingGit } = await import("@tests/backend/queries/loadCommits/fixtures");
      const recorder = recordingGit(bin);

      const state = await loadRepositoryState(createGit(own, recorder.gitPath));

      expect(state.remotes).toEqual([
        { name: "backup", fetchUrls: ["/srv/backup = here.git"], pushUrls: [] },
        { name: "origin", fetchUrls: ["https://example.invalid/origin.git"], pushUrls: [] },
        {
          name: "two.dots",
          fetchUrls: ["https://example.invalid/first.git", "https://example.invalid/second.git"],
          pushUrls: ["ssh://example.invalid/push.git"]
        }
      ]);
      expect(state.pushDefault).toBe("backup");
      const runs = recorder.runs();
      // The state is read again after every change to the work tree, so each process counts.
      // Asked remote by remote, three remotes took seven processes for their settings.
      expect(runs.filter((run) => run.startsWith("config "))).toHaveLength(1);
      const status = runs.find((run) => run.startsWith("status "));
      expect(status).toContain("--untracked-files=no");
      // Without these, Git also runs a status inside every submodule and counts how far the
      // branch is from its upstream, for answers the state does not use.
      expect(status).toContain("--ignore-submodules=dirty");
      expect(status).toContain("--no-ahead-behind");
    } finally {
      fs.rmSync(own, { recursive: true, force: true });
      fs.rmSync(bin, { recursive: true, force: true });
    }
  }
);
