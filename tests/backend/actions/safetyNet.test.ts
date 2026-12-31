import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deleteBranch, renameBranch } from "@/backend/actions/branch";
import { resetToCommit } from "@/backend/actions/commit";
import { mergeBranch } from "@/backend/actions/merge";
import { pushBranch } from "@/backend/actions/remote";
import { runRepositoryAction } from "@/backend/actions/repository";
import { recordedAction } from "@/backend/actions/safetyNet";
import { deleteTag } from "@/backend/actions/tag";
import { createGit } from "@/backend/gitClient";
import { loadAbsorbPlan } from "@/backend/queries/absorb";
import { loadAmendPlan, loadRewordPlan } from "@/backend/queries/editCommit";
import { loadBatchPlan, loadReflog } from "@/backend/queries/history";
import { loadBranches } from "@/backend/queries/loadBranches";
import { loadCommits } from "@/backend/queries/loadCommits";
import {
  loadRebasePlan,
  loadRepositoryState,
  loadStashes,
  squashRebasePlan
} from "@/backend/queries/repository";
import {
  loadSafetyNet,
  loadSafetyUndo,
  readSafetyJournal,
  safetyJournalFile,
  SAFETY_NET_LIMIT
} from "@/backend/queries/safetyNet";
import { loadSplitPlan } from "@/backend/queries/splitCommit";
import { loadCleanupPlan, loadFastForwardPlan } from "@/backend/queries/workflows";
import type { ActionRequest, RepositoryAction, SafetyRecord } from "@/backend/types";

import { makeRepo } from "@tests/backend/helpers";

let repo = "";
let dirs: string[] = [];
const read = (args: string[], cwd = repo) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const git = () => createGit(repo, "git");
const hash = (ref: string) => read(["rev-parse", ref]);

function write(file: string, contents: string) {
  fs.writeFileSync(path.join(repo, file), contents);
}
function commit(file: string, contents: string, message = contents) {
  write(file, contents);
  read(["add", "--", file]);
  read(["commit", "-q", "-m", message]);
  return hash("HEAD");
}

/** A request as a test spells it, every kind without its repository. */
type TestRequest = ActionRequest extends infer R
  ? R extends unknown
    ? Omit<R, "repo">
    : never
  : never;

/** Run one request as the extension does: through the Safety Net, then the backend function. */
function act(request: TestRequest, root = repo) {
  const full = { ...request, repo: root } as ActionRequest;
  const client = createGit(root, "git");
  return recordedAction(client, full, () => {
    switch (full.command) {
      case "resetToCommit":
        return resetToCommit(client, full);
      case "deleteBranch":
        return deleteBranch(client, full);
      case "deleteTag":
        return deleteTag(client, full);
      case "renameBranch":
        return renameBranch(client, full);
      case "mergeBranch":
        return mergeBranch(client, full, "git");
      case "pushBranch":
        return pushBranch(client, full);
      case "repositoryAction":
        return runRepositoryAction(client, full.action, "git");
      default:
        throw new Error(`No test dispatch for ${full.command}`);
    }
  });
}
const repositoryAction = (action: RepositoryAction) =>
  act({ command: "repositoryAction", requestId: "test", action });

/** Undo the action the header would offer to undo. */
async function undo() {
  const offered = await loadSafetyUndo(git());
  expect(offered).not.toBeNull();
  await runRepositoryAction(git(), { kind: "undoSafetyNet", id: offered!.id });
}
const undoRecord = (record: SafetyRecord) =>
  runRepositoryAction(git(), { kind: "undoSafetyNet", id: record.id });

/**
 * Everything Undo must put back: the refs (apart from the Safety Net's own), the stash list,
 * HEAD, the staged and unstaged changes and the untracked files, and branch settings.
 */
function snapshot() {
  return {
    refs: read(["for-each-ref", "--format=%(refname) %(objectname)"])
      .split("\n")
      .filter((line) => !line.startsWith("refs/branchwise/"))
      .join("\n"),
    stashes: read(["stash", "list", "--format=%H %gs"]),
    head: read(["rev-parse", "--symbolic-full-name", "HEAD"]) + " " + hash("HEAD"),
    status: read(["status", "--porcelain=v1", "--untracked-files=all"]),
    staged: read(["diff", "--cached"]),
    unstaged: read(["diff"]),
    config: read(["config", "--local", "--list"])
      .split("\n")
      .filter((line) => line.startsWith("branch."))
      .toSorted()
  };
}

/** Add a new repository, which holds `f` with "x", as the submodule `at`. */
function addSubmodule(at: string) {
  const source = makeRepo();
  dirs.push(source);
  read(["-c", "protocol.file.allow=always", "submodule", "add", "-q", source, at]);
  read(["commit", "-q", "-m", `add the submodule ${at}`]);
  const child = path.join(repo, at);
  read(["config", "user.name", "T"], child);
  read(["config", "user.email", "t@t.com"], child);
  return child;
}

/** Run `action`, check it recorded something and changed the repository, undo it, compare. */
async function roundTrip(action: () => Promise<{ record: SafetyRecord | null }>) {
  const before = snapshot();
  const { record } = await action();
  expect(record).not.toBeNull();
  expect(record!.state).toBe("done");
  expect(snapshot()).not.toEqual(before);
  await undo();
  expect(snapshot()).toEqual(before);
  expect((await readSafetyJournal(git())).at(-1)?.state).toBe("undone");
  return record!;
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

describe("recording and undoing each destructive action", () => {
  it("undoes soft, mixed and hard resets, bringing back discarded changes", async () => {
    commit("a", "one");
    commit("a", "two");
    const target = commit("a", "three");
    commit("b", "four");
    commit("a", "five");
    for (const resetMode of ["soft", "mixed", "hard"] as const) {
      write("a", "edited " + resetMode);
      write("b", "staged " + resetMode);
      read(["add", "--", "b"]);
      write("untracked", "stays");
      // eslint-disable-next-line no-await-in-loop
      const record = await roundTrip(() =>
        act({ command: "resetToCommit", commitHash: target, resetMode })
      );
      expect(record).toMatchObject({ head: "refs/heads/main", subject: "main" });
      // A soft reset discards nothing; the others keep the staged, or all, changes.
      expect(record.saved === null).toBe(resetMode === "soft");
      read(["reset", "-q", "--hard"]);
    }
  });

  it.each(["a sparse checkout", "files hidden from status"])(
    "keeps the index's marks when it undoes a mixed reset in %s",
    async (setup) => {
      for (const folder of ["in", "out"]) {
        fs.mkdirSync(path.join(repo, folder));
        commit(`${folder}/1`, "one");
      }
      commit("hidden", "as committed");
      commit("assumed", "as committed");
      commit("settings", "as committed");
      commit("out/2", "added by the commit the reset leaves behind");
      if (setup === "a sparse checkout") {
        read(["sparse-checkout", "set", "--cone", "in"]);
      } else {
        // One of them was staged before it was hidden, and then edited further.
        write("settings", "staged settings");
        read(["add", "--", "settings"]);
        read(["update-index", "--skip-worktree", "hidden", "settings"]);
        read(["update-index", "--assume-unchanged", "assumed"]);
        write("hidden", "my own settings");
        write("assumed", "my own settings");
        write("settings", "my own settings");
      }
      write("in/1", "staged");
      read(["add", "--", "in/1"]);
      const marks = read(["ls-files", "-v"]);
      expect(marks).toMatch(/^S /m);
      await roundTrip(() =>
        act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "mixed" })
      );
      expect(read(["ls-files", "-v"])).toBe(marks);
    }
  );

  it("undoes a mixed reset with a staged submodule that is left out of diffs", async () => {
    const child = addSubmodule("sub");
    commit("g", "one");
    read(["config", "submodule.sub.ignore", "all"]);
    read(["commit", "-q", "--allow-empty", "-m", "later"], child);
    read(["add", "--", "sub"]);
    const status = () => read(["status", "--porcelain", "--ignore-submodules=none"]);
    expect(status()).toBe("M  sub");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "mixed" });
    await undo();
    expect(status()).toBe("M  sub");
  });

  it.each(["fix", "error"])(
    "brings staged text back byte for byte with apply.whitespace=%s",
    async (setting) => {
      commit("notes.md", "one\n");
      read(["config", "apply.whitespace", setting]);
      write("notes.md", "one\na line break  \n");
      read(["add", "--", "notes.md"]);
      const staged = read(["ls-files", "--stage"]);
      await roundTrip(() =>
        act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" })
      );
      expect(read(["ls-files", "--stage"])).toBe(staged);
    }
  );

  it("undoes a hard reset while a submodule holds a build artefact", async () => {
    const child = addSubmodule("sub");
    commit("g", "one");
    fs.writeFileSync(path.join(child, "build.log"), "built");
    write("f", "my work");
    await roundTrip(() =>
      act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" })
    );
    expect(fs.readFileSync(path.join(child, "build.log"), "utf8")).toBe("built");
  });

  it("undoes a hard reset past the commit that moved a submodule", async () => {
    const child = addSubmodule("sub");
    read(["commit", "-q", "--allow-empty", "-m", "later"], child);
    read(["add", "--", "sub"]);
    read(["commit", "-q", "-m", "move the submodule"]);
    write("f", "my work");
    await roundTrip(() =>
      act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" })
    );
  });

  it("undoes a reset of a detached HEAD", async () => {
    commit("a", "one");
    commit("a", "two");
    read(["checkout", "-q", "--detach"]);
    const record = await roundTrip(() =>
      act({ command: "resetToCommit", commitHash: hash("HEAD~2"), resetMode: "hard" })
    );
    expect(record.changes.map((change) => change.ref)).toEqual(["HEAD"]);
  });

  it("undoes a rebase and an interactive squash", async () => {
    const base = hash("HEAD");
    read(["checkout", "-q", "-b", "topic"]);
    commit("t", "topic one");
    commit("t", "topic two");
    const head = commit("u", "topic three");
    read(["checkout", "-q", "main"]);
    commit("m", "main moves");
    read(["checkout", "-q", "topic"]);
    await roundTrip(() =>
      repositoryAction({ kind: "rebase", branch: "topic", onto: "main", expectedHead: head })
    );
    const plan = squashRebasePlan(await loadRebasePlan(git(), base), [
      hash("HEAD~2"),
      hash("HEAD~1")
    ]);
    const record = await roundTrip(() => repositoryAction({ kind: "interactiveRebase", plan }));
    expect(record.kind).toBe("interactiveRebase");
  });

  it("undoes an absorb, leaving the absorbed changes staged again", async () => {
    commit("a", "one\ntwo\n");
    commit("a", "one\ntwo\nthree\n", "three");
    write("a", "one\ntwo\nthree fixed\n");
    read(["add", "--", "a"]);
    const record = await roundTrip(async () =>
      repositoryAction({ kind: "absorb", plan: await loadAbsorbPlan(git()) })
    );
    expect(record).toMatchObject({ kind: "absorb", subject: "main" });
  });

  it("undoes a split, leaving the files as they were", async () => {
    commit("a", "one");
    write("b", "two");
    write("c", "three");
    read(["add", "--", "b", "c"]);
    read(["commit", "-q", "-m", "two files"]);
    const plan = await loadSplitPlan(git(), "HEAD");
    const record = await roundTrip(async () =>
      repositoryAction({
        kind: "splitCommit",
        plan,
        messages: ["first part", "second part"],
        assignment: plan.files.map((_, index) => index)
      })
    );
    expect(record).toMatchObject({ kind: "split", subject: "main" });
  });

  it("undoes message edits and amends, leaving the folded-in changes staged again", async () => {
    commit("a", "one");
    commit("b", "two");
    commit("c", "three");
    await roundTrip(async () =>
      repositoryAction({
        kind: "reword",
        plan: await loadRewordPlan(git(), "HEAD~1"),
        message: "two, reworded"
      })
    );
    await roundTrip(async () =>
      repositoryAction({
        kind: "reword",
        plan: await loadRewordPlan(git(), "HEAD"),
        message: "three, reworded"
      })
    );
    write("b", "two plus staged");
    read(["add", "--", "b"]);
    await roundTrip(async () =>
      repositoryAction({ kind: "amendCommit", plan: await loadAmendPlan(git(), "HEAD~1") })
    );
    await roundTrip(async () =>
      repositoryAction({ kind: "amendCommit", plan: await loadAmendPlan(git(), "HEAD") })
    );
    expect(read(["diff", "--cached", "--name-only"])).toBe("b");
  });

  it("recreates deleted and force-deleted branches with their settings", async () => {
    read(["remote", "add", "origin", "https://example.invalid/repo.git"]);
    read(["branch", "merged"]);
    read(["config", "branch.merged.remote", "origin"]);
    read(["config", "branch.merged.merge", "refs/heads/merged"]);
    const record = await roundTrip(() =>
      act({ command: "deleteBranch", branchName: "merged", forceDelete: false })
    );
    expect(record.config).toEqual([
      ["branch.merged.remote", "origin"],
      ["branch.merged.merge", "refs/heads/merged"]
    ]);
    read(["checkout", "-q", "-b", "unmerged"]);
    commit("x", "only here");
    read(["checkout", "-q", "main"]);
    await roundTrip(() =>
      act({ command: "deleteBranch", branchName: "unmerged", forceDelete: true })
    );
  });

  it("restores a dotted branch's settings in order and leaves newer empty values alone", async () => {
    read(["branch", "release.1"]);
    read(["config", "branch.release.1.description", "before"]);
    read(["config", "--add", "branch.release.1.notes", "first"]);
    read(["config", "--add", "branch.release.1.notes", "second"]);
    read(["config", "branch.release.description", "unrelated"]);
    const { record } = await act({
      command: "deleteBranch",
      branchName: "release.1",
      forceDelete: false
    });
    expect(record?.config).toHaveLength(3);
    read(["config", "branch.release.1.description", ""]);
    await undo();
    expect(read(["config", "--get-all", "branch.release.1.description"])).toBe("");
    expect(read(["config", "--get-all", "branch.release.1.notes"])).toBe("first\nsecond");
    expect(read(["config", "branch.release.description"])).toBe("unrelated");
  });

  it("undoes a cleanup of merged branches", async () => {
    read(["branch", "done-1"]);
    read(["branch", "done-2"]);
    await roundTrip(async () =>
      repositoryAction({ kind: "cleanup", plan: await loadCleanupPlan(git()) })
    );
  });

  it("recreates deleted lightweight and annotated tags as they were", async () => {
    read(["tag", "light"]);
    read(["tag", "-a", "-m", "notes", "annotated"]);
    await roundTrip(() => act({ command: "deleteTag", tagName: "light" }));
    const record = await roundTrip(() => act({ command: "deleteTag", tagName: "annotated" }));
    // The tag object itself comes back, not only the commit it names.
    expect(record.changes[0]!.old).toBe(hash("refs/tags/annotated"));
    expect(read(["cat-file", "-t", "annotated"])).toBe("tag");
  });

  it("renames a branch back, the checked-out one included", async () => {
    read(["branch", "old-name"]);
    read(["config", "branch.old-name.description", "kept"]);
    await roundTrip(() => act({ command: "renameBranch", oldName: "old-name", newName: "new" }));
    await roundTrip(() => act({ command: "renameBranch", oldName: "main", newName: "trunk" }));
  });

  it("puts a dropped stash back in the stash list", async () => {
    write("f", "stashed");
    read(["stash", "push", "-q", "-m", "keep me"]);
    const [stash] = await loadStashes(git());
    const record = await roundTrip(() =>
      repositoryAction({ kind: "stash", operation: "drop", stash: stash!, reinstateIndex: false })
    );
    expect(record).toMatchObject({ kind: "dropStash", subject: stash!.message });
  });

  it("undoes merges and fast-forwards of every branch", async () => {
    read(["checkout", "-q", "-b", "feature"]);
    commit("g", "feature work");
    read(["checkout", "-q", "main"]);
    commit("h", "main work");
    await roundTrip(() =>
      act({ command: "mergeBranch", branchName: "feature", createNewCommit: true })
    );

    read(["remote", "add", "origin", "https://example.invalid/repo.git"]);
    const base = hash("HEAD");
    const ahead = read(["commit-tree", `${base}^{tree}`, "-p", base, "-m", "upstream"]);
    for (const name of ["main", "behind"]) {
      if (name !== "main") {
        read(["branch", name, base]);
      }
      read(["update-ref", `refs/remotes/origin/${name}`, ahead]);
      read(["branch", `--set-upstream-to=origin/${name}`, name]);
    }
    const plan = await loadFastForwardPlan(git());
    expect(plan.branches.map((branch) => branch.name)).toEqual(["behind", "main"]);
    const record = await roundTrip(() =>
      repositoryAction({ kind: "fastForward", branches: plan.branches })
    );
    expect(record.changes.map((change) => change.ref)).toEqual([
      "refs/heads/behind",
      "refs/heads/main"
    ]);
  });

  it("undoes a cherry-pick and a revert of a commit range", async () => {
    read(["checkout", "-q", "-b", "source"]);
    const picks = [commit("p", "pick 1"), commit("q", "pick 2")];
    read(["checkout", "-q", "main"]);
    for (const operation of ["cherry-pick", "revert"] as const) {
      const hashes = operation === "cherry-pick" ? picks : [hash("HEAD")];
      if (operation === "revert") {
        commit("r", "to revert");
        hashes.splice(0, 1, hash("HEAD"));
      }
      // eslint-disable-next-line no-await-in-loop
      const plan = await loadBatchPlan(git(), hashes);
      // eslint-disable-next-line no-await-in-loop
      await roundTrip(() => repositoryAction({ kind: "batch", operation, plan, mainline: 1 }));
    }
  });

  it("records a force push with the remote branch's old commit, without offering to undo it", async () => {
    const remote = fs.realpathSync.native(fs.mkdtempSync(path.join(path.dirname(repo), "bare-")));
    dirs.push(remote);
    read(["init", "-q", "--bare"], remote);
    read(["remote", "add", "origin", remote]);
    commit("a", "pushed");
    read(["push", "-q", "-u", "origin", "main"]);
    const old = hash("origin/main");
    read(["commit", "-q", "--amend", "-m", "rewritten"]);
    const { record } = await act({
      command: "pushBranch",
      requestId: "push",
      branchName: "main",
      remote: "origin",
      remoteBranch: "main",
      setUpstream: false,
      expectedRemoteHash: old
    });
    expect(record).toMatchObject({
      kind: "forcePush",
      undoable: false,
      changes: [{ ref: "refs/remotes/origin/main", old, new: hash("HEAD") }]
    });
    expect(await loadSafetyUndo(git())).toBeNull();
    await expect(undoRecord(record!)).rejects.toThrow(/cannot undo/);
    // The old remote commit stays reachable through the backup, and is listed as lost.
    const [entry] = await loadSafetyNet(git());
    expect(entry!.lost.map((lost) => lost.hash)).toEqual([old]);
  });

  it("records only the reviewed remote deletion if the tracking ref moves during the action", async () => {
    const remote = repo + "-bare";
    dirs.push(remote);
    read(["init", "-q", "--bare", remote]);
    read(["remote", "add", "origin", remote]);
    read(["push", "-q", "origin", "HEAD:refs/heads/topic"]);
    const action = {
      kind: "deleteRemoteRef",
      remote: "origin",
      name: "topic",
      refType: "branch",
      expectedRemoteHash: hash("origin/topic")
    } as const;
    const request = { command: "repositoryAction", repo, requestId: "test", action } as const;
    const later = commit("g", "new remote tip");
    const client = git();
    await expect(
      recordedAction(client, request, () => {
        read(["push", "-q", "origin", "HEAD:refs/heads/topic"]);
        return runRepositoryAction(client, action, "git");
      })
    ).rejects.toThrow(/changed/);
    expect(await readSafetyJournal(client)).toEqual([]);
    expect(read(["rev-parse", "refs/heads/topic"], remote)).toBe(later);

    const { record } = await repositoryAction({ ...action, expectedRemoteHash: later });
    expect(record).toMatchObject({
      state: "done",
      undoable: false,
      changes: [{ ref: "refs/remotes/origin/topic", old: later, new: null }]
    });
  });
});

describe("Undo's safeguards", () => {
  it("refuses once a recorded ref has moved, and changes nothing", async () => {
    commit("a", "one");
    commit("a", "two");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~2"), resetMode: "hard" });
    commit("b", "later work");
    const before = snapshot();
    const offered = await loadSafetyUndo(git());
    await expect(
      runRepositoryAction(git(), { kind: "undoSafetyNet", id: offered!.id })
    ).rejects.toThrow(/main changed after the Hard Reset of main/);
    expect(snapshot()).toEqual(before);

    read(["branch", "gone"]);
    await act({ command: "deleteBranch", branchName: "gone", forceDelete: false });
    read(["branch", "gone"]);
    await expect(undo()).rejects.toThrow(/gone changed/);
  });

  it("refuses when uncommitted changes would be overwritten", async () => {
    const base = hash("HEAD");
    commit("a", "one");
    await act({ command: "resetToCommit", commitHash: base, resetMode: "hard" });
    write("a", "new work in a file the undo would bring back");
    const before = snapshot();
    await expect(undo()).rejects.toThrow(/Stash untracked files/);
    expect(snapshot()).toEqual(before);
  });

  it("refuses with advice that leaves Undo possible", async () => {
    commit("a", "one");
    const tip = commit("b", "two");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" });
    const reason = () =>
      undo().then(
        () => "",
        (error: Error) => error.message
      );
    write("f", "new work");
    read(["add", "--", "f"]);
    // Committing would move the branch, and Undo refuses once it has moved.
    expect(await reason()).toMatch(/unstage/);
    expect(await reason()).not.toMatch(/commit/i);
    read(["reset", "-q"]);
    write("b", "in the way of the file Undo brings back");
    expect(await reason()).toMatch(/\bb\b/);
    expect(await reason()).not.toMatch(/commit or/i);
    read(["stash", "push", "-q", "--include-untracked"]);
    await undo();
    expect(hash("HEAD")).toBe(tip);
  });

  it("refuses over uncommitted changes, whether or not the reset discarded any", async () => {
    commit("a", "one");
    const tip = commit("f", "two");
    for (const edited of [false, true]) {
      write("a", edited ? "discarded" : "one");
      // eslint-disable-next-line no-await-in-loop
      await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" });
      write("f", "new work");
      // eslint-disable-next-line no-await-in-loop
      await expect(undo()).rejects.toThrow(/Stash (?:them|your changes) first/);
      read(["stash", "push", "-q"]);
      // eslint-disable-next-line no-await-in-loop
      await undo();
      expect(hash("HEAD")).toBe(tip);
      expect(fs.readFileSync(path.join(repo, "a"), "utf8")).toBe(edited ? "discarded" : "one");
      read(["reset", "-q", "--hard"]);
    }
  });

  it.each(["amend", "absorb"])(
    "undoes an %s only on its own branch, where the changes stay staged",
    async (kind) => {
      commit("a", "one\n");
      read(["branch", "topic"]);
      write("a", "folded in\n");
      read(["add", "--", "a"]);
      const before = snapshot();
      await repositoryAction(
        kind === "amend"
          ? { kind: "amendCommit", plan: await loadAmendPlan(git(), "HEAD") }
          : { kind: "absorb", plan: await loadAbsorbPlan(git()) }
      );
      read(["checkout", "-q", "topic"]);
      const elsewhere = snapshot();
      await expect(undo()).rejects.toThrow(/Check out main first/);
      expect(snapshot()).toEqual(elsewhere);
      read(["checkout", "-q", "main"]);
      await undo();
      expect(snapshot()).toEqual(before);
    }
  );

  it("undoes a message edit from another branch, where no change is at stake", async () => {
    const tip = commit("a", "one");
    read(["branch", "topic"]);
    await repositoryAction({
      kind: "reword",
      plan: await loadRewordPlan(git(), "HEAD"),
      message: "one, reworded"
    });
    read(["checkout", "-q", "topic"]);
    await undo();
    expect(hash("main")).toBe(tip);
  });

  it("refuses over a submodule staged since the reset", async () => {
    const child = addSubmodule("sub");
    commit("g", "one");
    write("f", "my work");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" });
    read(["commit", "-q", "--allow-empty", "-m", "later"], child);
    read(["add", "--", "sub"]);
    const before = snapshot();
    await expect(undo()).rejects.toThrow(/unstage/);
    expect(snapshot()).toEqual(before);
  });

  it("refuses to undo a mixed reset over staged changes", async () => {
    commit("a", "one");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "mixed" });
    write("b", "staged later");
    read(["add", "--", "b"]);
    await expect(undo()).rejects.toThrow(/unstage/);
  });

  it("refuses while an operation is stopped, and completes a merge recorded before it stopped", async () => {
    read(["checkout", "-q", "-b", "other"]);
    commit("f", "other side");
    read(["checkout", "-q", "main"]);
    commit("f", "main side");
    const before = snapshot();
    await expect(
      act({ command: "mergeBranch", branchName: "other", createNewCommit: false })
    ).rejects.toThrow(/conflicts/);
    const [pending] = await readSafetyJournal(git());
    expect(pending).toMatchObject({ kind: "merge", state: "pending", operation: "merge" });
    expect(await loadSafetyUndo(git())).toBeNull();
    await expect(undoRecord(pending!)).rejects.toThrow(/in progress/);

    write("f", "resolved");
    read(["add", "--", "f"]);
    const [state] = [await loadRepositoryState(git())];
    await repositoryAction({
      kind: "recover",
      operation: state.operation!,
      resolution: "continue"
    });
    expect((await readSafetyJournal(git()))[0]).toMatchObject({ state: "done" });
    await undo();
    expect(snapshot()).toEqual(before);
  });

  it("writes the record and its backups before the action starts", async () => {
    commit("a", "one");
    const tip = hash("HEAD");
    const request = {
      command: "resetToCommit",
      repo,
      commitHash: hash("HEAD~1"),
      resetMode: "hard"
    } as const;
    let seen: [SafetyRecord | undefined, string] | undefined;
    await recordedAction(git(), request, async () => {
      seen = [
        (await readSafetyJournal(git())).at(-1),
        read(["for-each-ref", "--format=%(objectname)", "refs/branchwise/backup/"])
      ];
      await resetToCommit(git(), request);
    });
    expect(seen?.[0]).toMatchObject({
      kind: "hardReset",
      state: "pending",
      changes: [{ ref: "refs/heads/main", old: tip, new: tip }]
    });
    expect(seen?.[1]).toBe(tip);
    expect((await readSafetyJournal(git()))[0]).toMatchObject({
      state: "done",
      changes: [{ ref: "refs/heads/main", old: tip, new: hash("HEAD") }]
    });
  });

  it("refuses to move a branch checked out in another worktree", async () => {
    const other = path.join(path.dirname(repo), path.basename(repo) + "-wt");
    dirs.push(other);
    read(["branch", "elsewhere"]);
    const base = hash("HEAD");
    read(["worktree", "add", "-q", other, "elsewhere"]);
    commit("a", "one");
    read(["remote", "add", "origin", "https://example.invalid/repo.git"]);
    read(["update-ref", "refs/remotes/origin/elsewhere", hash("HEAD")]);
    read(["branch", "--set-upstream-to=origin/elsewhere", "elsewhere"]);
    read(["checkout", "-q", "--detach", base], other);
    const plan = await loadFastForwardPlan(git());
    await repositoryAction({ kind: "fastForward", branches: plan.branches });
    read(["checkout", "-q", "elsewhere"], other);
    await expect(undo()).rejects.toThrow(/checked out in the worktree/);
  });

  it("forgets an action that failed before changing anything", async () => {
    read(["checkout", "-q", "-b", "unmerged"]);
    commit("x", "only here");
    read(["checkout", "-q", "main"]);
    await expect(
      act({ command: "deleteBranch", branchName: "unmerged", forceDelete: false })
    ).rejects.toThrow();
    expect(await readSafetyJournal(git())).toEqual([]);
    expect(read(["for-each-ref", "refs/branchwise/"])).toBe("");
  });

  it("offers the action before an undone one next", async () => {
    read(["branch", "first"]);
    read(["branch", "second"]);
    await act({ command: "deleteBranch", branchName: "first", forceDelete: false });
    await act({ command: "deleteBranch", branchName: "second", forceDelete: false });
    expect((await loadSafetyUndo(git()))?.title).toBe("Deletion of Branch second");
    await undo();
    expect((await loadSafetyUndo(git()))?.title).toBe("Deletion of Branch first");
    expect((await loadRepositoryState(git())).undo?.title).toBe("Deletion of Branch first");
    await undo();
    expect(await loadSafetyUndo(git())).toBeNull();
    expect(read(["for-each-ref", "--format=%(refname:short)", "refs/heads/"]).split("\n")).toEqual([
      "first",
      "main",
      "second"
    ]);
  });
});

describe("the backups", () => {
  it("keep lost commits out of the graph, the branch lists and the reflog's refs", async () => {
    const base = hash("HEAD");
    const lost = [commit("a", "lost one"), commit("a", "lost two")];
    await act({ command: "resetToCommit", commitHash: base, resetMode: "hard" });
    expect(read(["for-each-ref", "--format=%(refname)", "refs/branchwise/"])).toMatch(
      /^refs\/branchwise\/backup\/\d+-0\/old-0$/
    );
    for (const showRemoteBranches of [true, false]) {
      // eslint-disable-next-line no-await-in-loop
      const graph = await loadCommits(git(), {
        branchName: "",
        maxCommits: 50,
        showRemoteBranches,
        hard: true,
        dateType: "Commit Date",
        showUncommittedChanges: false
      });
      expect(graph.commits.map((row) => row.hash)).toEqual([base]);
      expect(graph.commits.flatMap((row) => row.refs.map((ref) => ref.name))).toEqual(["main"]);
    }
    const branches = await loadBranches(git(), {
      showRemoteBranches: true,
      hiddenRemotes: [],
      hard: true,
      repo,
      gitPath: "git"
    });
    expect(JSON.stringify(branches)).not.toContain("branchwise");
    const reflog = await loadReflog(git(), { offset: 0, lostOnly: true });
    expect(reflog.refs).toEqual(["HEAD", "refs/heads/main"]);
    expect(new Set(reflog.entries.map((entry) => entry.hash))).toEqual(new Set(lost));

    const [entry] = await loadSafetyNet(git());
    expect(entry).toMatchObject({ title: "Hard Reset of main", restorable: true });
    expect(entry!.lost.map((item) => item.subject)).toEqual(["lost two", "lost one"]);
  });

  it("list the lost commits of an older record beside one that lost hundreds", async () => {
    const base = hash("HEAD");
    commit("a", "lost one");
    commit("a", "lost two");
    await act({ command: "resetToCommit", commitHash: base, resetMode: "hard" });
    const time = Math.floor(Date.now() / 1000) + 10;
    const commits = Array.from({ length: 600 }, (_, index) =>
      [
        "commit refs/heads/long",
        `committer T <t@t.com> ${time + index} +0000`,
        "data 5",
        "later",
        ...(index === 0 ? [`from ${base}`] : []),
        ""
      ].join("\n")
    );
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: commits.join("\n") });
    await act({ command: "deleteBranch", branchName: "long", forceDelete: true });

    const [deletion, reset] = await loadSafetyNet(git());
    expect(deletion).toMatchObject({ kind: "deleteBranch", moreLost: true });
    expect(deletion!.lost).toHaveLength(10);
    expect(reset).toMatchObject({ kind: "hardReset", moreLost: false });
    expect(reset!.lost.map((item) => item.subject)).toEqual(["lost two", "lost one"]);
  });

  it("are listed without changing anything on disk", async () => {
    commit("a", "one");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" });
    const journal = fs.readFileSync(await safetyJournalFile(git()), "utf8");
    const before = [snapshot(), read(["for-each-ref"])];
    await loadSafetyNet(git());
    await loadSafetyUndo(git());
    expect([snapshot(), read(["for-each-ref"])]).toEqual(before);
    expect(fs.readFileSync(await safetyJournalFile(git()), "utf8")).toBe(journal);
  });

  it("prune the oldest records past the limit, and records and backups older than 30 days", async () => {
    const base = hash("HEAD");
    const now = Date.now();
    const day = 24 * 60 * 60 * 1000;
    const records: SafetyRecord[] = [];
    // Five records older than 30 days, then one more than the limit of recent ones.
    for (let index = 0; index < SAFETY_NET_LIMIT + 6; index++) {
      const time = index < 5 ? now - 40 * day + index : now - day + index;
      const id = `${time}-0`;
      read(["update-ref", `refs/branchwise/backup/${id}/old-0`, base]);
      records.push({
        id,
        kind: "deleteBranch",
        subject: `branch-${index}`,
        detail: "",
        date: Math.floor(time / 1000),
        head: "refs/heads/main",
        mode: "keep",
        changes: [{ ref: `refs/heads/branch-${index}`, old: base, new: null }],
        saved: null,
        stash: null,
        config: [],
        undoable: true,
        state: "done",
        operation: null
      });
    }
    // Backups no record names: a recent one stays, an old one goes.
    read(["update-ref", `refs/branchwise/backup/${now - 2 * day}-0/old-0`, base]);
    read(["update-ref", `refs/branchwise/backup/${now - 31 * day}-0/old-0`, base]);
    const file = await safetyJournalFile(git());
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify({ version: 1, records }));

    read(["branch", "doomed"]);
    await act({ command: "deleteBranch", branchName: "doomed", forceDelete: false });

    const kept = await readSafetyJournal(git());
    expect(kept).toHaveLength(SAFETY_NET_LIMIT);
    expect(kept[0]!.subject).toBe("branch-7");
    expect(kept.at(-1)!.subject).toBe("doomed");
    const ids = new Set(
      read(["for-each-ref", "--format=%(refname)", "refs/branchwise/backup/"])
        .split("\n")
        .map((ref) => ref.split("/")[3])
    );
    expect(ids).toEqual(new Set([...kept.map((record) => record.id), `${now - 2 * day}-0`]));
  });
});

describe("records of actions that stop part way", () => {
  /** `main` and `other` both change `f`, so replaying one onto the other stops. */
  function conflicting() {
    read(["checkout", "-q", "-b", "other"]);
    commit("f", "other side");
    read(["checkout", "-q", "main"]);
    return commit("f", "main side");
  }
  async function continueStopped() {
    const state = await loadRepositoryState(git());
    await repositoryAction({
      kind: "recover",
      operation: state.operation!,
      resolution: "continue"
    });
  }

  it("completes a stopped merge after another worktree records a deletion", async () => {
    const start = conflicting();
    const linked = repo + "-linked";
    dirs.push(linked);
    read(["worktree", "add", "-qb", "second", linked]);
    read(["tag", "spare"]);
    await expect(
      act({ command: "mergeBranch", branchName: "other", createNewCommit: false })
    ).rejects.toThrow(/conflicts/);
    const [pending] = await readSafetyJournal(git());
    const otherGit = createGit(linked, "git");
    await act({ command: "deleteTag", tagName: "spare" }, linked);
    expect((await loadSafetyNet(otherGit)).find((item) => item.id === pending!.id)?.state).toBe(
      "pending"
    );

    write("f", "resolved");
    read(["add", "--", "f"]);
    await continueStopped();
    const merge = (await readSafetyJournal(git())).find((item) => item.id === pending!.id)!;
    expect(merge.state).toBe("done");
    await undoRecord(merge);
    expect(hash("HEAD")).toBe(start);
    expect(read(["tag", "--list", "spare"])).toBe("");
  });

  it("recognizes a merge aborted in another worktree from the shared journal", async () => {
    conflicting();
    const linked = repo + "-linked";
    dirs.push(linked);
    read(["worktree", "add", "-qb", "second", linked]);
    await expect(
      act({ command: "mergeBranch", branchName: "other", createNewCommit: false }, linked)
    ).rejects.toThrow(/conflicts/);
    expect((await loadSafetyNet(git()))[0]?.state).toBe("pending");
    read(["merge", "--abort"], linked);
    expect((await loadSafetyNet(git()))[0]?.state).toBe("unfinished");
  });

  it("keeps both journal entries when linked worktrees record actions together", async () => {
    const linked = repo + "-linked";
    dirs.push(linked);
    read(["worktree", "add", "-qb", "second", linked]);
    read(["tag", "one"]);
    read(["tag", "two"]);
    await Promise.all([
      act({ command: "deleteTag", tagName: "one" }),
      act({ command: "deleteTag", tagName: "two" }, linked)
    ]);
    const records = await readSafetyJournal(git());
    expect(records.map((item) => item.subject).toSorted()).toEqual(["one", "two"]);
    expect(records.every((item) => item.state === "done")).toBe(true);
  });

  it("leaves a record unfinished when the operation it waited for was another one", async () => {
    const start = conflicting();
    await expect(
      repositoryAction({ kind: "rebase", branch: "main", onto: "other", expectedHead: start })
    ).rejects.toThrow();
    expect((await readSafetyJournal(git())).at(-1)).toMatchObject({
      state: "pending",
      operation: "rebase"
    });

    // In a terminal the rebase is aborted, work goes on, and another rebase stops.
    read(["rebase", "--abort"]);
    commit("g", "later work");
    expect(() => read(["rebase", "other"])).toThrow();
    write("f", "resolved");
    read(["add", "--", "f"]);
    await continueStopped();

    // That rebase began at "later work", not where the recorded one did. Completing the record
    // with it would offer an Undo that rewinds the branch to before "later work".
    expect(read(["log", "--format=%s", "-1"])).toBe("later work");
    expect((await readSafetyJournal(git())).at(-1)).toMatchObject({
      kind: "rebase",
      state: "unfinished"
    });
    expect(await loadSafetyUndo(git())).toBeNull();
  });

  it("completes the record when the same rebase is continued, and Undo puts the branch back", async () => {
    const start = conflicting();
    const before = snapshot();
    await expect(
      repositoryAction({ kind: "rebase", branch: "main", onto: "other", expectedHead: start })
    ).rejects.toThrow();
    write("f", "resolved");
    read(["add", "--", "f"]);
    await continueStopped();

    expect((await readSafetyJournal(git())).at(-1)).toMatchObject({ state: "done" });
    await undo();
    expect(snapshot()).toEqual(before);
  });

  it.each(["abort", "continue"] as const)(
    "completes an amend of an older commit that stopped, after %s",
    async (resolution) => {
      const target = commit("a", "one\n");
      commit("a", "two\n");
      write("a", "three\n");
      read(["add", "--", "a"]);
      const before = snapshot();
      const plan = await loadAmendPlan(git(), target);
      await expect(repositoryAction({ kind: "amendCommit", plan })).rejects.toThrow();
      // The amend first commits the staged changes, so the rebase began at that commit.
      for (let stops = 0; ; stops++) {
        // eslint-disable-next-line no-await-in-loop
        const { operation } = await loadRepositoryState(git());
        if (operation === null) {
          break;
        }
        expect(stops).toBeLessThan(5);
        if (resolution === "continue") {
          write("a", `resolved ${stops}\n`);
          read(["add", "--", "a"]);
        }
        // Continuing may stop again, at the next commit.
        // eslint-disable-next-line no-await-in-loop
        await repositoryAction({ kind: "recover", operation, resolution }).catch(() => {});
      }
      expect(hash("HEAD")).not.toBe(before.head.split(" ")[1]);
      expect((await readSafetyJournal(git())).at(-1)).toMatchObject({
        kind: "amend",
        state: "done"
      });
      await undo();
      expect(snapshot()).toMatchObject({ head: before.head, status: "M  a", unstaged: "" });
      expect(read(["show", ":a"])).toBe(resolution === "abort" ? "three" : "resolved 1");
    }
  );

  it("completes a pick of several commits that stopped after the first", async () => {
    read(["checkout", "-q", "-b", "source"]);
    const clean = commit("a", "applies cleanly");
    const clash = commit("f", "source side");
    read(["checkout", "-q", "main"]);
    commit("f", "main side");
    const before = snapshot();
    const plan = await loadBatchPlan(git(), [clean, clash]);
    await expect(
      repositoryAction({ kind: "batch", operation: "cherry-pick", plan, mainline: 1 })
    ).rejects.toThrow();
    // HEAD has moved by the first pick; the sequence still began where the record says.
    write("f", "resolved");
    read(["add", "--", "f"]);
    await continueStopped();

    expect((await readSafetyJournal(git())).at(-1)).toMatchObject({ state: "done" });
    await undo();
    expect(snapshot()).toEqual(before);
  });

  it("keeps a stopped rebase's record when another rebase is refused meanwhile", async () => {
    const start = conflicting();
    const before = snapshot();
    await expect(
      repositoryAction({ kind: "rebase", branch: "main", onto: "other", expectedHead: start })
    ).rejects.toThrow();
    // Refused, as an operation is in progress. Its record must not take the stopped one's place.
    await expect(
      repositoryAction({ kind: "rebase", branch: "main", onto: "other", expectedHead: start })
    ).rejects.toThrow(/in progress/);
    const records = await readSafetyJournal(git());
    expect(records.map((record) => record.state)).toEqual(["pending"]);

    write("f", "resolved");
    read(["add", "--", "f"]);
    await continueStopped();
    expect((await readSafetyJournal(git())).map((record) => record.state)).toEqual(["done"]);
    await undo();
    expect(snapshot()).toEqual(before);
  });
});

describe("what a reset would destroy", () => {
  it("refuses a hard reset over an untracked file the target tracks, and records nothing", async () => {
    const base = hash("HEAD");
    const target = commit("notes", "notes as committed");
    fs.mkdirSync(path.join(repo, "docs"));
    commit("docs/guide", "guide as committed");
    const further = hash("HEAD");
    read(["reset", "-q", "--hard", base]);
    write("notes", "never committed");
    write("f", "an edit to a tracked file");
    const before = snapshot();

    await expect(
      act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
    ).rejects.toThrow(/notes/);
    expect(snapshot()).toEqual(before);
    expect(fs.readFileSync(path.join(repo, "notes"), "utf8")).toBe("never committed");
    expect(await readSafetyJournal(git())).toEqual([]);
    expect(read(["for-each-ref", "refs/branchwise/"])).toBe("");

    // A file where the target has a folder is as much in the way, and so is an ignored file.
    fs.rmSync(path.join(repo, "notes"));
    write("docs", "a file named like the folder");
    await expect(
      act({ command: "resetToCommit", commitHash: further, resetMode: "hard" })
    ).rejects.toThrow(/docs/);
    fs.rmSync(path.join(repo, "docs"));
    fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), "notes\n");
    write("notes", "ignored, never committed");
    await expect(
      act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
    ).rejects.toThrow(/notes/);
    expect(fs.readFileSync(path.join(repo, "notes"), "utf8")).toBe("ignored, never committed");

    // Soft and mixed resets write no file, and a hard reset with nothing in the way goes ahead.
    await act({ command: "resetToCommit", commitHash: target, resetMode: "mixed" });
    expect(fs.readFileSync(path.join(repo, "notes"), "utf8")).toBe("ignored, never committed");
    read(["reset", "-q", "--mixed", base]);
    fs.rmSync(path.join(repo, "notes"));
    await act({ command: "resetToCommit", commitHash: further, resetMode: "hard" });
    expect(fs.readFileSync(path.join(repo, "docs", "guide"), "utf8")).toBe("guide as committed");
  });

  it.each([
    [false, "notes"],
    [true, "notes"],
    [false, "deep/notes"]
  ])(
    "keeps an untracked directory replacing a tracked file (assume-unchanged: %s, holding %s)",
    async (assumed, file) => {
      const target = hash("HEAD");
      if (assumed) {
        read(["update-index", "--assume-unchanged", "f"]);
      }
      fs.renameSync(path.join(repo, "f"), path.join(repo, "original"));
      const kept = path.join(repo, "f", file);
      fs.mkdirSync(path.dirname(kept), { recursive: true });
      fs.writeFileSync(kept, "never committed");
      fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), `f/${file}\n`);
      await expect(
        act({ command: "resetToCommit", resetMode: "hard", commitHash: target })
      ).rejects.toThrow(/untracked/);
      expect(fs.readFileSync(kept, "utf8")).toBe("never committed");
      expect(await readSafetyJournal(git())).toEqual([]);
    }
  );

  it("allows a hard reset that leaves an untracked directory in place", async () => {
    const base = hash("HEAD");
    commit("extra", "tracked only in the newer commit");
    fs.renameSync(path.join(repo, "extra"), path.join(repo, "original"));
    fs.mkdirSync(path.join(repo, "extra"));
    write("extra/notes", "local only");
    await act({ command: "resetToCommit", resetMode: "hard", commitHash: base });
    expect(hash("HEAD")).toBe(base);
    expect(fs.readFileSync(path.join(repo, "extra", "notes"), "utf8")).toBe("local only");
  });

  it("resets hard out of a conflicted stash pop, and Undo brings the conflicted files back", async () => {
    write("f", "stashed edit");
    read(["stash", "push", "-q"]);
    commit("f", "committed since");
    expect(() => read(["stash", "pop"])).toThrow();
    expect((await loadRepositoryState(git())).operation).toBeNull();
    const conflicted = fs.readFileSync(path.join(repo, "f"), "utf8");
    expect(conflicted).toContain("<<<<<<<");

    // Nothing is in progress to abort, so a hard reset is the way out.
    await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
    expect(read(["status", "--porcelain"])).toBe("");
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("committed since");

    await undo();
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe(conflicted);
    // The file comes back as an unstaged change: nothing with conflict markers is staged.
    expect(read(["diff", "--cached", "--name-only"])).toBe("");
    expect(read(["status", "--porcelain"])).toBe("M f");
  });

  it.each([false, true])(
    "keeps edits to assume-unchanged files, which status hides (beside other changes: %s)",
    async (others) => {
      commit("config.json", "as committed");
      const tip = commit("later", "one");
      read(["update-index", "--assume-unchanged", "config.json"]);
      write("config.json", "my own settings");
      if (others) {
        write("f", "unstaged");
        write("g", "staged");
        read(["add", "--", "g"]);
      }
      expect(read(["status", "--porcelain"])).toBe(others ? "M f\nA  g" : "");
      const target = hash("HEAD~1");
      await act({ command: "resetToCommit", commitHash: target, resetMode: "hard" });
      expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("as committed");

      await undo();
      expect(hash("HEAD")).toBe(tip);
      expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("my own settings");
      expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe(others ? "unstaged" : "x");
      expect(read(["diff", "--cached", "--name-only"])).toBe(others ? "g" : "");
      // Still hidden, so that the next commit of every change does not take the settings along.
      expect(read(["ls-files", "-v", "config.json"])).toBe("h config.json");
    }
  );

  // Only Linux lets a file have such a name.
  it.runIf(process.platform === "linux")(
    "keeps edits to an assume-unchanged file whose name is not UTF-8",
    async () => {
      const file = Buffer.concat([Buffer.from(repo + "/caf"), Buffer.from([0xe9])]);
      fs.writeFileSync(file, "as committed");
      read(["add", "--all"]);
      read(["commit", "-q", "-m", "latin"]);
      execFileSync("git", ["update-index", "--assume-unchanged", "-z", "--stdin"], {
        cwd: repo,
        input: execFileSync("git", ["ls-files", "-z", "caf*"], { cwd: repo })
      });
      const marks = read(["ls-files", "-v"]);
      fs.writeFileSync(file, "my own settings");
      await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
      expect(fs.readFileSync(file, "utf8")).toBe("as committed");
      await undo();
      expect(fs.readFileSync(file, "utf8")).toBe("my own settings");
      expect(read(["ls-files", "-v"])).toBe(marks);
    }
  );

  it("keeps an edit made within the second the index was written", async () => {
    // Only the time is left to tell the edit by, and it is the one the index was written at.
    read(["config", "core.trustctime", "false"]);
    commit("config.json", "as committed");
    read(["update-index", "--assume-unchanged", "config.json"]);
    const written = 1_700_000_000;
    fs.utimesSync(path.join(repo, "f"), written, written);
    read(["update-index", "--refresh"]);
    write("f", "y");
    fs.utimesSync(path.join(repo, "f"), written, written);
    fs.utimesSync(path.join(repo, ".git", "index"), written, written);
    await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("x");
    await undo();
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("y");
  });

  it("refuses to undo a hard reset over new edits to an assume-unchanged file", async () => {
    commit("config.json", "as committed");
    commit("other.json", "as committed");
    const tip = commit("g", "later");
    read(["update-index", "--assume-unchanged", "config.json", "other.json"]);
    write("config.json", "my own settings");
    write("f", "edited");
    await act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" });

    // Git hides these edits, and refuses to write over them only once the branch is back.
    write("config.json", "typed again");
    write("other.json", "not in the way");
    const before = hash("HEAD");
    await expect(undo()).rejects.toThrow(/marked assume-unchanged.*: config\.json\. /);
    expect(hash("HEAD")).toBe(before);
    expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("typed again");
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("x");

    read(["checkout", "--", "config.json"]);
    await undo();
    expect(hash("HEAD")).toBe(tip);
    expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("my own settings");
    expect(fs.readFileSync(path.join(repo, "other.json"), "utf8")).toBe("not in the way");
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("edited");
  });

  it("keeps edits to an assume-unchanged file while the index holds conflicts", async () => {
    commit("config.json", "as committed");
    write("f", "stashed edit");
    read(["stash", "push", "-q"]);
    commit("f", "committed since");
    read(["update-index", "--assume-unchanged", "config.json"]);
    write("config.json", "my own settings");
    expect(() => read(["stash", "pop"])).toThrow();
    const conflicted = fs.readFileSync(path.join(repo, "f"), "utf8");
    await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
    expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("as committed");
    await undo();
    expect(fs.readFileSync(path.join(repo, "config.json"), "utf8")).toBe("my own settings");
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe(conflicted);
  });

  it("resets hard over a file added with intent to add, and Undo brings its text back", async () => {
    write("new.txt", "a draft");
    write("gone.txt", "deleted since");
    read(["add", "--intent-to-add", "new.txt", "gone.txt"]);
    fs.rmSync(path.join(repo, "gone.txt"));
    write("f", "edited");
    await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("x");
    expect(fs.existsSync(path.join(repo, "new.txt"))).toBe(false);
    await undo();
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("edited");
    expect(fs.readFileSync(path.join(repo, "new.txt"), "utf8")).toBe("a draft");
    expect(read(["status", "--porcelain"])).toBe("M f\nA  new.txt");
  });

  it("resets hard over a file renamed by hand whose new name has intent to add", async () => {
    const text = "one\ntwo\nthree\n";
    commit("old.txt", text);
    fs.renameSync(path.join(repo, "old.txt"), path.join(repo, "new.txt"));
    read(["add", "--intent-to-add", "new.txt"]);
    // Git takes the two for a rename, so neither counts as added.
    expect(read(["diff", "--name-status"])).toBe("R100\told.txt\tnew.txt");
    await act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" });
    expect(read(["status", "--porcelain"])).toBe("");
    await undo();
    expect(fs.existsSync(path.join(repo, "old.txt"))).toBe(false);
    expect(fs.readFileSync(path.join(repo, "new.txt"), "utf8")).toBe(text);
  });

  it.each([
    ["a file inside a submodule", "lib/f", "lib"],
    ["a file where a submodule stands", "lib", "lib"],
    ["a file where a folder with a submodule stands", "lib", "lib/sub"]
  ])("refuses a hard reset that would write %s", async (_, file, at) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    commit(file, "from before the submodule");
    read(["rm", "-rq", "--", file]);
    const child = addSubmodule(at);
    fs.writeFileSync(path.join(child, "f"), "never committed");
    const before = snapshot();
    await expect(
      act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" })
    ).rejects.toThrow(new RegExp(`repository.*: ${at}/\\.`));
    expect(fs.readFileSync(path.join(child, "f"), "utf8")).toBe("never committed");
    expect(snapshot()).toEqual(before);
    expect(await readSafetyJournal(git())).toEqual([]);
  });

  it.each(["lib", "lib/sub"])(
    "refuses a hard reset over an untracked file where the submodule %s goes",
    async (at) => {
      const base = hash("HEAD");
      addSubmodule(at);
      const target = hash("HEAD");
      read(["reset", "-q", "--hard", base]);
      fs.rmSync(path.join(repo, "lib"), { recursive: true, force: true });
      write("lib", "never committed");
      const reset = () => act({ command: "resetToCommit", commitHash: target, resetMode: "hard" });
      await expect(reset()).rejects.toThrow(/untracked files.*: lib\./);
      expect(fs.readFileSync(path.join(repo, "lib"), "utf8")).toBe("never committed");

      // A folder there stays, with all that is in it.
      fs.rmSync(path.join(repo, "lib"));
      fs.mkdirSync(path.join(repo, at), { recursive: true });
      write(`${at}/notes`, "never committed");
      await reset();
      expect(fs.readFileSync(path.join(repo, at, "notes"), "utf8")).toBe("never committed");
    }
  );

  it("refuses a hard reset over a file where a submodule left out of diffs goes", async () => {
    const start = hash("HEAD");
    read(["update-index", "--add", "--cacheinfo", `160000,${start},lib`]);
    read(["commit", "-qm", "add a submodule"]);
    const target = hash("HEAD");
    read(["reset", "-q", "--hard", start]);
    read(["config", "diff.ignoreSubmodules", "all"]);
    write("lib", "never committed");
    await expect(
      act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
    ).rejects.toThrow(/untracked files.*: lib\./);
    expect(fs.readFileSync(path.join(repo, "lib"), "utf8")).toBe("never committed");
    expect(hash("HEAD")).toBe(start);
    expect(await readSafetyJournal(git())).toEqual([]);
  });

  it.each(["file", ...(process.platform === "win32" ? [] : ["link"])])(
    "refuses a hard reset over a %s that replaced an indexed submodule",
    async (kind) => {
      const start = hash("HEAD");
      read(["update-index", "--add", "--cacheinfo", `160000,${start},lib`]);
      read(["commit", "-qm", "add a submodule"]);
      const target = hash("HEAD");
      const file = path.join(repo, "lib");
      if (kind === "file") {
        write("lib", "never committed");
      } else {
        fs.symlinkSync("never committed", file);
      }
      const kept = () => (kind === "file" ? fs.readFileSync(file, "utf8") : fs.readlinkSync(file));
      for (const mark of ["--no-assume-unchanged", "--assume-unchanged"]) {
        read(["update-index", mark, "lib"]);
        // eslint-disable-next-line no-await-in-loop
        await expect(
          act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
        ).rejects.toThrow(/untracked files.*: lib\./);
        expect(kept()).toBe("never committed");
      }
      expect(await readSafetyJournal(git())).toEqual([]);
      // Removing a submodule leaves a file in its place alone.
      await act({ command: "resetToCommit", commitHash: start, resetMode: "hard" });
      expect(kept()).toBe("never committed");
    }
  );

  it("allows a hard reset that only adds a file beside those of a submodule", async () => {
    fs.mkdirSync(path.join(repo, "lib"));
    const target = commit("lib/new", "from before the submodule");
    read(["rm", "-rq", "--", "lib"]);
    const child = addSubmodule("lib");
    fs.writeFileSync(path.join(child, "f"), "never committed");
    await act({ command: "resetToCommit", commitHash: target, resetMode: "hard" });
    expect(hash("HEAD")).toBe(target);
    expect(fs.readFileSync(path.join(child, "f"), "utf8")).toBe("never committed");
  });

  it("refuses a hard reset that submodule.recurse would carry into a submodule's changes", async () => {
    const child = addSubmodule("sub");
    const older = hash("HEAD:sub");
    fs.writeFileSync(path.join(child, "notes"), "tracked in the submodule for a while");
    read(["add", "--", "notes"], child);
    read(["commit", "-q", "-m", "notes"], child);
    read(["add", "--", "sub"]);
    read(["commit", "-q", "-m", "submodule with notes"]);
    read(["rm", "-q", "--", "notes"], child);
    read(["commit", "-q", "-m", "no notes"], child);
    read(["add", "--", "sub"]);
    read(["commit", "-q", "-m", "submodule without notes"]);
    const tip = hash("HEAD");
    read(["config", "submodule.recurse", "true"]);
    const reset = (target: string) =>
      act({ command: "resetToCommit", commitHash: hash(target), resetMode: "hard" });

    fs.writeFileSync(path.join(child, "f"), "uncommitted work");
    await expect(reset("HEAD")).rejects.toThrow(/submodules?.*: sub\b/);
    expect(fs.readFileSync(path.join(child, "f"), "utf8")).toBe("uncommitted work");
    read(["checkout", "-q", "--", "f"], child);

    // A file the submodule does not track is in the way of the commit it would move to.
    fs.writeFileSync(path.join(child, "notes"), "never committed");
    await expect(reset("HEAD~1")).rejects.toThrow(/sub\/notes/);
    expect(fs.readFileSync(path.join(child, "notes"), "utf8")).toBe("never committed");
    expect(hash("HEAD")).toBe(tip);
    expect(await readSafetyJournal(git())).toEqual([]);

    // With nothing to lose, the submodule moves along.
    await reset("HEAD~2");
    expect(read(["rev-parse", "HEAD"], child)).toBe(older);
    expect(fs.readFileSync(path.join(child, "notes"), "utf8")).toBe("never committed");
  });

  it("refuses a hard reset during a stopped merge, which Undo could not bring back", async () => {
    read(["checkout", "-q", "-b", "topic"]);
    commit("f", "topic side");
    read(["checkout", "-q", "main"]);
    commit("f", "main side");
    await expect(
      act({ command: "mergeBranch", branchName: "topic", createNewCommit: false })
    ).rejects.toThrow(/conflicts/);
    write("f", "resolved by hand");
    read(["add", "--", "f"]);
    const journal = await readSafetyJournal(git());
    await expect(
      act({ command: "resetToCommit", commitHash: hash("HEAD"), resetMode: "hard" })
    ).rejects.toThrow(/Finish or abort/);
    expect(await readSafetyJournal(git())).toEqual(journal);
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("resolved by hand");
    read(["commit", "-q", "-m", "merged"]);
    expect(read(["log", "-1", "--format=%P"]).split(" ")).toEqual([hash("HEAD^1"), hash("topic")]);
  });

  it("refuses to undo a hard reset, a merge or a rebase over staged changes it would unstage", async () => {
    const base = hash("HEAD");
    commit("a", "one");
    await act({ command: "resetToCommit", commitHash: base, resetMode: "hard" });
    write("b", "staged since");
    read(["add", "--", "b"]);
    const before = snapshot();

    await expect(undo()).rejects.toThrow(/unstage/);
    expect(snapshot()).toEqual(before);

    // Unstaged, the same change is no obstacle: Undo leaves it where it is.
    read(["reset", "-q", "--", "b"]);
    await undo();
    expect(read(["log", "--format=%s", "-1"])).toBe("one");
    expect(fs.readFileSync(path.join(repo, "b"), "utf8")).toBe("staged since");
  });
});

describe("files and worktrees a reset or its Undo must leave alone", () => {
  it("keeps an untracked link even if its destination already has the incoming path", async () => {
    const base = hash("HEAD");
    fs.mkdirSync(path.join(repo, "folder"));
    const target = commit("folder/file", "incoming");
    read(["reset", "--hard", base]);
    fs.mkdirSync(path.join(repo, "elsewhere"));
    write("elsewhere/file", "local");
    const link = path.join(repo, "folder");
    fs.symlinkSync(path.join(repo, "elsewhere"), link, "junction");

    await expect(
      act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
    ).rejects.toThrow(/untracked.*folder/);
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true);
    expect(fs.readFileSync(path.join(link, "file"), "utf8")).toBe("local");
    expect(hash("HEAD")).toBe(base);
  });

  it("keeps an untracked file whose name differs in case on a case-insensitive volume", async ({
    skip
  }) => {
    const base = hash("HEAD");
    const target = commit("Notes.txt", "checked in");
    read(["reset", "--hard", base]);
    write("notes.txt", "local only");
    if (!fs.existsSync(path.join(repo, "Notes.txt"))) {
      skip("This volume distinguishes file names by case.");
    }

    await expect(
      act({ command: "resetToCommit", commitHash: target, resetMode: "hard" })
    ).rejects.toThrow(/untracked/);
    expect(fs.readFileSync(path.join(repo, "notes.txt"), "utf8")).toBe("local only");
    expect(hash("HEAD")).toBe(base);
    expect(await readSafetyJournal(git())).toEqual([]);
  });

  it("still lets a tracked file change case", async () => {
    const older = commit("Notes.txt", "checked in");
    read(["mv", "-f", "Notes.txt", "notes.txt"]);
    read(["commit", "-qm", "lowercase"]);
    await act({ command: "resetToCommit", commitHash: older, resetMode: "hard" });
    expect(hash("HEAD")).toBe(older);
    expect(fs.readFileSync(path.join(repo, "Notes.txt"), "utf8")).toBe("checked in");
  });

  it.each(["committed", "staged"])(
    "preserves an ignored file created after a hard reset removed a %s file",
    async (source) => {
      const base = hash("HEAD");
      if (source === "committed") {
        commit("local.txt", "before reset");
      } else {
        write("local.txt", "before reset");
        read(["add", "--", "local.txt"]);
      }
      const { record } = await act({
        command: "resetToCommit",
        commitHash: base,
        resetMode: "hard"
      });
      fs.writeFileSync(path.join(repo, ".git", "info", "exclude"), "local.txt\n");
      write("local.txt", "local only");

      await expect(undoRecord(record!)).rejects.toThrow(/local.txt/);
      expect(fs.readFileSync(path.join(repo, "local.txt"), "utf8")).toBe("local only");
      expect(hash("HEAD")).toBe(base);
      expect((await loadSafetyUndo(git()))?.id).toBe(record!.id);

      fs.renameSync(path.join(repo, "local.txt"), path.join(repo, "saved.txt"));
      await undoRecord(record!);
      expect(fs.readFileSync(path.join(repo, "local.txt"), "utf8")).toBe("before reset");
      expect(fs.readFileSync(path.join(repo, "saved.txt"), "utf8")).toBe("local only");
    }
  );

  it("keeps a detached HEAD and its saved edits in the worktree that reset it", async () => {
    const base = hash("HEAD");
    const tip = commit("f", "tracked later");
    const linked = repo + "-linked";
    dirs.push(linked);
    read(["worktree", "add", "--detach", linked, base]);
    read(["checkout", "--detach", tip]);
    write("f", "my edits");
    const { record } = await act({ command: "resetToCommit", commitHash: base, resetMode: "hard" });
    const other = createGit(linked, "git");

    expect.soft(await loadSafetyUndo(other)).toBeNull();
    expect.soft((await loadSafetyNet(other))[0]?.restorable).toBe(false);
    await expect(
      runRepositoryAction(other, { kind: "undoSafetyNet", id: record!.id })
    ).rejects.toThrow(/worktree/);
    expect(read(["rev-parse", "HEAD"], linked)).toBe(base);
    expect(fs.readFileSync(path.join(linked, "f"), "utf8")).toBe("x");
    expect((await readSafetyJournal(git()))[0]?.state).toBe("done");

    await undo();
    expect(hash("HEAD")).toBe(tip);
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("my edits");
  });
});

describe("which action a Safety Net record belongs to", () => {
  it("does not undo a commit made between a reset and its journal update", async () => {
    const base = hash("HEAD");
    const old = commit("f", "before reset");
    const client = git();
    const request = {
      command: "resetToCommit",
      repo,
      commitHash: base.slice(0, 12),
      resetMode: "hard"
    } as const;
    const { record, result: later } = await recordedAction(client, request, async () => {
      await resetToCommit(client, request);
      return commit("f", "another client's commit");
    });
    expect.soft(record?.changes).toEqual([{ ref: "refs/heads/main", old, new: base }]);
    await expect(undoRecord(record!)).rejects.toThrow(/changed/);
    expect(hash("HEAD")).toBe(later);
  });

  it("keeps a backup without offering Undo when a failed action saw another client's commit", async () => {
    const base = hash("HEAD");
    const old = commit("f", "before action");
    const client = git();
    await expect(
      recordedAction(
        client,
        { command: "resetToCommit", repo, commitHash: base, resetMode: "soft" },
        async () => {
          commit("f", "someone else's change");
          throw new Error("reset refused");
        }
      )
    ).rejects.toThrow("reset refused");
    const [entry] = await loadSafetyNet(client);
    expect(entry).toMatchObject({ state: "unfinished", restorable: false });
    expect(await loadSafetyUndo(client)).toBeNull();
    expect(hash(`refs/branchwise/backup/${entry!.id}/old-0`)).toBe(old);
  });

  it("forgets a hard reset Git refused, so that the action before it can still be undone", async () => {
    commit("settings", "older");
    commit("settings", "newer");
    read(["branch", "topic"]);
    await act({ command: "deleteBranch", branchName: "topic", forceDelete: true });
    read(["update-index", "--skip-worktree", "settings"]);
    write("settings", "my own settings");
    write("f", "unstaged");
    write("g", "staged");
    read(["add", "--", "g"]);
    const before = snapshot();
    await expect(
      act({ command: "resetToCommit", commitHash: hash("HEAD~1"), resetMode: "hard" })
    ).rejects.toThrow(/settings/);
    expect(snapshot()).toEqual(before);
    expect((await loadSafetyUndo(git()))?.title).toBe("Deletion of Branch topic");
    const records = await readSafetyJournal(git());
    expect(records.map((record) => record.kind)).toEqual(["deleteBranch"]);
    expect(
      read(["for-each-ref", "--format=%(refname)", "refs/branchwise/"]).split("\n")
    ).toHaveLength(1);
  });

  it("keeps the backup of a failed hard reset that already changed files", async () => {
    write("f", "unstaged");
    write("g", "staged");
    read(["add", "--", "g"]);
    const request = {
      command: "resetToCommit",
      repo,
      commitHash: hash("HEAD"),
      resetMode: "hard"
    } as const;
    await expect(
      recordedAction(git(), request, () => {
        write("f", "x");
        throw new Error("stopped part way");
      })
    ).rejects.toThrow("stopped part way");
    const [record] = await readSafetyJournal(git());
    expect(record).toMatchObject({ kind: "hardReset", state: "unfinished" });
    expect(read(["show", `${record!.saved}:f`])).toBe("unstaged");
  });

  it("keeps a branch movement out of Undo when Git rejects a deletion", async () => {
    read(["branch", "temp"]);
    const moved = read(["commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "not merged"]);
    const client = git();
    const request = {
      command: "deleteBranch",
      repo,
      branchName: "temp",
      forceDelete: false
    } as const;
    await expect(
      recordedAction(client, request, async () => {
        read(["branch", "-f", "temp", moved]);
        await deleteBranch(client, request);
      })
    ).rejects.toThrow();
    expect(await loadSafetyUndo(client)).toBeNull();
    expect(hash("temp")).toBe(moved);
  });

  it("refuses to replace a tag recreated after the deletion but before recording it", async () => {
    read(["tag", "old"]);
    const newer = commit("f", "new work");
    const client = git();
    const request = { command: "deleteTag", repo, tagName: "old" } as const;
    const { record } = await recordedAction(client, request, async () => {
      await deleteTag(client, request);
      read(["tag", "old", newer]);
    });
    await expect(undoRecord(record!)).rejects.toThrow(/changed/);
    expect(hash("old")).toBe(newer);
  });

  it("leaves a branch alone when another client moved it before fast-forward validation", async () => {
    const tip = commit("g", "upstream");
    read(["branch", "behind", "HEAD^"]);
    read(["remote", "add", "origin", "."]);
    read(["update-ref", "refs/remotes/origin/behind", tip]);
    read(["branch", "--set-upstream-to=origin/behind", "behind"]);
    const client = git();
    const { branches } = await loadFastForwardPlan(client);
    expect(branches.map(({ name }) => name)).toEqual(["behind"]);
    const action = { kind: "fastForward", branches } as const;
    await expect(
      recordedAction(
        client,
        { command: "repositoryAction", repo, requestId: "ff", action },
        async () => {
          read(["branch", "-f", "behind", tip]);
          await runRepositoryAction(client, action, "git");
        }
      )
    ).rejects.toThrow(/changed/);
    expect(await loadSafetyUndo(client)).toBeNull();
    expect(hash("behind")).toBe(tip);
  });

  it("completes a merge when an unrelated action ran in the same worktree in between", async () => {
    read(["checkout", "-q", "-b", "other"]);
    commit("f", "other side");
    read(["checkout", "-q", "main"]);
    const start = commit("f", "main side");
    read(["tag", "spare"]);
    await expect(
      act({ command: "mergeBranch", branchName: "other", createNewCommit: false })
    ).rejects.toThrow(/conflicts/);
    await act({ command: "deleteTag", tagName: "spare" });
    write("f", "both");
    read(["add", "--", "f"]);
    const { operation } = await loadRepositoryState(git());
    await repositoryAction({ kind: "recover", operation: operation!, resolution: "continue" });

    const merge = (await loadSafetyNet(git())).find((entry) => entry.kind === "merge");
    expect(merge).toMatchObject({ state: "done", restorable: true });
    await undoRecord(merge!);
    expect(hash("HEAD")).toBe(start);
    expect(read(["tag", "--list", "spare"])).toBe("");
  });

  it("never records another client's branch move as a rejected cleanup", async () => {
    const old = hash("HEAD");
    read(["branch", "temp"]);
    const tip = commit("g", "later work");
    const plan = await loadCleanupPlan(git());
    expect(plan.branches).toContainEqual({ name: "temp", hash: old });
    const client = git();
    const action = { kind: "cleanup", plan } as const;
    // The branch moves after the backup and before the action validates its plan.
    await expect(
      recordedAction(
        client,
        { command: "repositoryAction", repo, requestId: "cleanup", action },
        async () => {
          read(["branch", "-f", "temp", tip]);
          return runRepositoryAction(client, action, "git");
        }
      )
    ).rejects.toThrow(/plan changed/);
    const offer = await loadSafetyUndo(client);
    if (offer) {
      await undo();
    }
    expect.soft(hash("temp")).toBe(tip);
    expect(offer).toBeNull();
  });
});

it("only undoes the branches a partially completed cleanup actually removed", async () => {
  read(["branch", "first"]);
  read(["branch", "second"]);
  const plan = await loadCleanupPlan(git());
  const lock = path.join(repo, ".git", "refs", "heads", "second.lock");
  fs.writeFileSync(lock, "");
  try {
    await expect(repositoryAction({ kind: "cleanup", plan })).rejects.toThrow(/Deleted 1/);
  } finally {
    fs.unlinkSync(lock);
  }
  expect((await readSafetyJournal(git())).at(-1)?.changes.map((change) => change.ref)).toEqual([
    "refs/heads/first"
  ]);
  const next = commit("f", "second moved since");
  read(["branch", "-f", "second", next]);
  await undo();
  expect(hash("first")).toBe(plan.base);
  expect(hash("second")).toBe(next);
});

it("leaves a deleted branch that another client recreated before the journal settled", async () => {
  read(["branch", "temp"]);
  const tip = commit("f", "new work");
  const action = { kind: "cleanup", plan: await loadCleanupPlan(git()) } as const;
  const client = git();
  const { record } = await recordedAction(
    client,
    { command: "repositoryAction", repo, requestId: "cleanup", action },
    async () => {
      await runRepositoryAction(client, action, "git");
      read(["branch", "temp", tip]);
    }
  );
  await expect(undoRecord(record!)).rejects.toThrow(/changed/);
  expect(hash("temp")).toBe(tip);
});
