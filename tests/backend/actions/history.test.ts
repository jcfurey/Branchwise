import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import {
  loadBatchPlan,
  loadComparison,
  loadHistory,
  loadReflog,
  loadRestorePlan,
  loadStagedPlan
} from "@/backend/queries/history";
import { loadOperation } from "@/backend/queries/operation";
import { repositoryQuery } from "@/backend/queries/repository";
import { loadWorkspace } from "@/backend/queries/workspace";
import type { HistoryFilter, RepositoryAction } from "@/backend/types";

import { makeRepo } from "@tests/backend/helpers";

let repo: string;
let dirs: string[];
const read = (args: string[], cwd = repo) =>
  execFileSync("git", args, { cwd, stdio: "pipe" }).toString().trim();
const run = (action: RepositoryAction) => runRepositoryAction(createGit(repo, "git"), action);
const git = () => createGit(repo, "git");
const filter = (patch: Partial<HistoryFilter> = {}): HistoryFilter => ({
  text: "",
  author: "",
  since: "",
  until: "",
  path: "",
  revision: "",
  follow: false,
  ...patch
});
function commit(file: string, contents: string | Buffer, message: string, cwd = repo) {
  fs.writeFileSync(path.join(cwd, file), contents);
  read(["add", "--", file], cwd);
  read(["commit", "-m", message], cwd);
  return read(["rev-parse", "HEAD"], cwd);
}
beforeEach(() => {
  repo = makeRepo();
  dirs = [repo];
});
afterEach(() => {
  vi.unstubAllEnvs();
  for (const dir of dirs) {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

describe("history inspection", () => {
  it("handles unborn repositories, ordinary hexadecimal words and invalid calendar dates", async () => {
    const wanted = commit("word", "word", "a dead branch");
    expect((await loadHistory(git(), filter({ text: "dead" }), 0)).entries[0]?.hash).toBe(wanted);
    await expect(loadHistory(git(), filter({ since: "2026-02-31" }), 0)).rejects.toThrow("dates");
    read(["checkout", "--orphan", "unborn"]);
    read(["branch", "-D", "main"]);
    expect(await loadHistory(git(), filter(), 0)).toEqual({ entries: [], more: false });
  });
  it("searches beyond the first page with literal message/author filters and SHA lookup", async () => {
    const wanted = commit("old", "old", "needle [literal]");
    for (let index = 0; index < 105; index++) {
      read(["commit", "--allow-empty", "-m", "later " + index]);
    }
    const first = await loadHistory(git(), filter(), 0);
    expect(first.entries).toHaveLength(100);
    expect(first.more).toBe(true);
    expect((await loadHistory(git(), filter(), 100)).entries).toHaveLength(7);
    expect(
      (await loadHistory(git(), filter({ text: "[literal]", author: "t@t.com" }), 0)).entries.map(
        (entry) => entry.hash
      )
    ).toEqual([wanted]);
    expect(
      (await loadHistory(git(), filter({ text: wanted.slice(0, 10) }), 0)).entries[0]?.hash
    ).toBe(wanted);
    await expect(loadHistory(git(), filter({ since: "--all" }), 0)).rejects.toThrow("dates");
    await expect(
      loadHistory(git(), filter({ since: "2026-09-10", until: "2026-09-01" }), 0)
    ).rejects.toThrow("start date");
  });

  it("shows the commit an ID names, or nothing when another filter rules it out", async () => {
    const older = commit("a", "a", "older, by T");
    read([
      "-c",
      "user.name=Ann",
      "-c",
      "user.email=ann@example.invalid",
      "commit",
      "--allow-empty",
      "-m",
      "newer, by Ann"
    ]);
    const newer = read(["rev-parse", "HEAD"]);
    const found = async (patch: Partial<HistoryFilter>) =>
      (await loadHistory(git(), filter(patch), 0)).entries.map((entry) => entry.hash);

    expect(await found({ text: newer })).toEqual([newer]);
    expect(await found({ text: newer.slice(0, 8), author: "Ann" })).toEqual([newer]);
    // With a filter the commit does not meet, the search went on from it and showed the nearest
    // ancestor that did: another commit than the one asked for.
    expect(await found({ text: newer, author: "t@t.com" })).toEqual([]);
    expect(await found({ text: newer, path: "a" })).toEqual([]);
    expect(await found({ text: older, path: "a" })).toEqual([older]);

    // The commits that branch and tag names point to are held to the path in the same way.
    read(["tag", "v-newer", newer]);
    read(["tag", "v-older", older]);
    // Made within one second, the two have no certain order.
    expect((await found({ tag: "v-" })).toSorted()).toEqual([newer, older].toSorted());
    expect(await found({ tag: "v-", path: "a" })).toEqual([older]);
  });

  it("follows renames and preserves unusual file names", async () => {
    const before = process.platform === "win32" ? "old [name] file.txt" : "old\tname\nfile.txt";
    const after = "new [name].txt";
    const first = commit(before, "old", "old name");
    read(["mv", "--", before, after]);
    read(["commit", "-m", "rename file"]);
    commit(after, "new", "edit new name");
    const result = await loadHistory(git(), filter({ path: after, follow: true }), 0);
    expect(result.entries).toHaveLength(3);
    expect(result.entries.at(-1)).toMatchObject({ hash: first, filePath: before });
    expect(result.entries[1]).toMatchObject({
      filePath: after,
      previousPath: before,
      change: "R100"
    });
  });

  it("compares endpoints and changes since a common ancestor with unique commits", async () => {
    const base = read(["rev-parse", "HEAD"]);
    read(["checkout", "-b", "left"]);
    const left = commit("left", "left", "left only");
    read(["checkout", "-b", "right", base]);
    const right = commit("right", "right", "right only");
    const endpoints = await loadComparison(git(), "left", "right", false);
    expect(endpoints.files.map((file) => file.status).toSorted()).toEqual(["A", "D"]);
    const contribution = await loadComparison(git(), "left", "right", true);
    expect(contribution.base).toBe(base);
    expect(contribution.files).toEqual([{ status: "A", before: "right", after: "right" }]);
    expect(contribution.leftOnly.entries.map((entry) => entry.hash)).toEqual([left]);
    expect(contribution.rightOnly.entries.map((entry) => entry.hash)).toEqual([right]);
  });

  it("recovers a reflog commit into a new branch without changing HEAD", async () => {
    const lost = commit("lost", "lost", "recover me");
    read(["reset", "--hard", "HEAD^"]);
    const head = read(["rev-parse", "HEAD"]);
    expect(
      (await loadReflog(git(), { offset: 0 })).entries.some(
        (entry) => entry.hash === lost && entry.date > 0 && entry.lost
      )
    ).toBe(true);
    await run({ kind: "recoverBranch", hash: lost, name: "recovered" });
    expect(read(["rev-parse", "recovered"])).toBe(lost);
    expect(read(["rev-parse", "HEAD"])).toBe(head);
    await expect(run({ kind: "recoverBranch", hash: lost, name: "recovered" })).rejects.toThrow();
  });
});

describe("file restoration", () => {
  it("restores binary content to the current name while preserving staged changes", async () => {
    const bytes = Buffer.from([0, 255, 128, 10, 42]);
    const original = commit("before.bin", bytes, "binary original");
    read(["mv", "before.bin", "after.bin"]);
    read(["commit", "-m", "rename"]);
    fs.writeFileSync(path.join(repo, "after.bin"), "staged");
    read(["add", "after.bin"]);
    fs.writeFileSync(path.join(repo, "after.bin"), "unstaged");
    const index = read(["write-tree"]);
    const plan = await loadRestorePlan(git(), original, "before.bin", "after.bin");
    expect(plan.dirty).toBe(true);
    await run({ kind: "restoreFile", plan });
    expect(fs.readFileSync(path.join(repo, "after.bin"))).toEqual(bytes);
    expect(read(["write-tree"])).toBe(index);
    expect(fs.existsSync(path.join(repo, "before.bin"))).toBe(false);
  });

  it("keeps replaced contents as a Git object and undoes the restore byte for byte", async () => {
    const historical = commit("data.bin", Buffer.from([1, 2, 3]), "historical");
    // Bytes a line-ending or text filter would change, with a CR and invalid UTF-8.
    const local = Buffer.from([0, 13, 10, 255, 254, 0x0d, 0x0a, 97]);
    fs.writeFileSync(path.join(repo, "data.bin"), local);
    if (process.platform !== "win32") {
      fs.chmodSync(path.join(repo, "data.bin"), 0o755);
    }
    const plan = await loadRestorePlan(git(), historical, "data.bin", "data.bin");
    const effect = await run({ kind: "restoreFile", plan });
    expect(fs.readFileSync(path.join(repo, "data.bin"))).toEqual(Buffer.from([1, 2, 3]));
    if (effect?.kind !== "restored" || effect.backup === null) {
      throw new Error("no backup");
    }
    expect(effect.backup).toMatchObject({ path: "data.bin", symlink: false });
    expect(execFileSync("git", ["cat-file", "blob", effect.backup.blob], { cwd: repo })).toEqual(
      local
    );

    await run({ kind: "undoRestore", backup: effect.backup });
    expect(fs.readFileSync(path.join(repo, "data.bin"))).toEqual(local);
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(repo, "data.bin")).mode & 0o777).toBe(0o755);
    }
  });

  it("offers no undo when the file was missing or already matched", async () => {
    const historical = commit("same", "same", "same");
    const unchanged = await loadRestorePlan(git(), historical, "same", "same");
    expect(await run({ kind: "restoreFile", plan: unchanged })).toEqual({
      kind: "restored",
      backup: null
    });
    const created = await loadRestorePlan(git(), historical, "same", "new-copy");
    expect(await run({ kind: "restoreFile", plan: created })).toEqual({
      kind: "restored",
      backup: null
    });
  });

  it("refuses to undo over edits made after the restore", async () => {
    const historical = commit("f", "historical", "historical");
    fs.writeFileSync(path.join(repo, "f"), "local");
    const plan = await loadRestorePlan(git(), historical, "f", "f");
    const effect = await run({ kind: "restoreFile", plan });
    fs.writeFileSync(path.join(repo, "f"), "edited after the restore");
    if (effect?.kind !== "restored" || effect.backup === null) {
      throw new Error("no backup");
    }
    await expect(run({ kind: "undoRestore", backup: effect.backup })).rejects.toThrow(
      effect.backup.blob
    );
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("edited after the restore");
  });

  it("undoes a restore after the file was staged, and leaves the staged version alone", async () => {
    const historical = commit("f", "historical", "historical");
    commit("f", "later", "later");
    fs.writeFileSync(path.join(repo, "f"), "local");
    const plan = await loadRestorePlan(git(), historical, "f", "f");
    const effect = await run({ kind: "restoreFile", plan });
    if (effect?.kind !== "restored" || effect.backup === null) {
      throw new Error("no backup");
    }
    read(["add", "--", "f"]);
    fs.writeFileSync(path.join(repo, "f"), "edited after the restore");
    await expect(run({ kind: "undoRestore", backup: effect.backup })).rejects.toThrow("changed");
    fs.writeFileSync(path.join(repo, "f"), "historical");
    await run({ kind: "undoRestore", backup: effect.backup });
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("local");
    expect(read(["show", ":f"])).toBe("historical");
  });

  it("refuses stale previews and paths through a symlink or outside the repository", async () => {
    const plan = await loadRestorePlan(git(), "HEAD", "f", "f");
    fs.writeFileSync(path.join(repo, "f"), "new local edits");
    await expect(run({ kind: "restoreFile", plan })).rejects.toThrow("changed");
    await expect(loadRestorePlan(git(), "HEAD", "f", "../outside")).rejects.toThrow("inside");
    await expect(loadRestorePlan(git(), "HEAD", "f", ".git/config")).rejects.toThrow("inside");
    fs.symlinkSync(
      path.dirname(repo),
      path.join(repo, "link"),
      process.platform === "win32" ? "junction" : "dir"
    );
    await expect(loadRestorePlan(git(), "HEAD", "f", "link/outside")).rejects.toThrow(
      "normal directory"
    );
    expect(fs.readFileSync(path.join(repo, "f"), "utf8")).toBe("new local edits");
  });

  it.each(["--skip-worktree", "--assume-unchanged"])(
    "warns about local edits that %s hides from status",
    async (flag) => {
      commit("config", "committed", "configuration");
      expect((await loadRestorePlan(git(), "HEAD", "config", "config")).dirty).toBe(false);
      read(["update-index", flag, "--", "config"]);
      fs.writeFileSync(path.join(repo, "config"), "local only");
      expect(read(["status", "--porcelain"])).toBe("");
      expect((await loadRestorePlan(git(), "HEAD", "config", "config")).dirty).toBe(true);
    }
  );

  it("compares contents after line-ending conversion and symlink targets", async () => {
    commit(".gitattributes", "*.txt text eol=crlf\n", "attributes");
    commit("crlf.txt", "a\r\nb\r\n", "converted");
    expect((await loadRestorePlan(git(), "HEAD", "crlf.txt", "crlf.txt")).dirty).toBe(false);
    if (process.platform !== "win32") {
      fs.symlinkSync("crlf.txt", path.join(repo, "link"));
      read(["add", "link"]);
      read(["commit", "-m", "link"]);
      read(["update-index", "--assume-unchanged", "link"]);
      expect((await loadRestorePlan(git(), "HEAD", "link", "link")).dirty).toBe(false);
      fs.unlinkSync(path.join(repo, "link"));
      fs.symlinkSync("elsewhere", path.join(repo, "link"));
      expect((await loadRestorePlan(git(), "HEAD", "link", "link")).dirty).toBe(true);
    }
  });

  it.each([
    ["letter case", "Docs/ReadMe.md", "docs/readme.md"],
    ["Unicode form", "café.md", "café.md"]
  ])("warns when the filesystem matches a name with a different %s", async (_, stored, asked) => {
    fs.mkdirSync(path.join(repo, path.dirname(stored)), { recursive: true });
    const historical = commit(stored, "committed", "stored name");
    // Only case-insensitive or normalizing filesystems, such as those on macOS and Windows,
    // resolve the requested name to the stored file.
    const aliased = fs.existsSync(path.join(repo, asked));
    read(["update-index", "--skip-worktree", "--", stored]);
    const plan = await loadRestorePlan(git(), historical, stored, asked);
    expect(plan.dirty).toBe(aliased);
  });

  it.each(["a submodule", "an uninitialized submodule", "an untracked clone", "an ignored clone"])(
    "refuses to restore through %s and leaves its file unchanged",
    async (kind) => {
      fs.mkdirSync(path.join(repo, "vendor"));
      const vendored = commit("vendor/x", "superproject history", "vendor a file");
      read(["rm", "-r", "-q", "--", "vendor"]);
      read(["commit", "-m", "unvendor"]);
      const nested = makeRepo();
      dirs.push(nested);
      commit("x", "nested history", "nested file", nested);
      if (kind.endsWith("submodule")) {
        read(["-c", "protocol.file.allow=always", "submodule", "add", "-q", nested, "vendor"]);
        read(["commit", "-m", "add submodule"]);
        if (kind === "an uninitialized submodule") {
          read(["submodule", "deinit", "-q", "-f", "--", "vendor"]);
        }
      } else {
        read(["clone", "-q", nested, "vendor"]);
        if (kind === "an ignored clone") {
          commit(".gitignore", "vendor/\n", "ignore vendor");
        }
      }
      const local = path.join(repo, "vendor", "x");
      if (kind !== "an uninitialized submodule") {
        fs.writeFileSync(local, "uncommitted nested edits");
      }
      const plan = {
        source: vendored,
        sourcePath: "vendor/x",
        destination: "vendor/x",
        snapshot: "",
        dirty: false
      };

      await expect(loadRestorePlan(git(), vendored, "vendor/x", "vendor/x")).rejects.toThrow(
        "nested repository"
      );
      await expect(run({ kind: "previewFileRestore", plan })).rejects.toThrow("nested repository");
      await expect(run({ kind: "restoreFile", plan })).rejects.toThrow("nested repository");
      expect(fs.existsSync(local) && fs.readFileSync(local, "utf8")).toBe(
        kind === "an uninitialized submodule" ? false : "uncommitted nested edits"
      );
    }
  );
});

describe("ordered actions and fixup", () => {
  it("uses the submitted order for multiple cherry-picks and reverts", async () => {
    const base = read(["rev-parse", "HEAD"]);
    read(["checkout", "-b", "topic"]);
    const first = commit("a", "a", "first");
    const second = commit("b", "b", "second");
    read(["checkout", "main"]);
    await run({
      kind: "batch",
      operation: "cherry-pick",
      plan: await loadBatchPlan(git(), [second, first]),
      mainline: 0
    });
    expect(read(["log", "-2", "--reverse", "--format=%s"]).split("\n")).toEqual([
      "second",
      "first"
    ]);
    const picks = read(["rev-list", base + "..HEAD"]).split("\n");
    await run({
      kind: "batch",
      operation: "revert",
      plan: await loadBatchPlan(git(), picks),
      mainline: 0
    });
    expect(read(["diff", base, "HEAD"])).toBe("");
  });

  it("keeps the Git sequencer for conflict recovery across a batch", async () => {
    read(["checkout", "-b", "topic"]);
    const first = commit("f", "topic", "conflict");
    const second = commit("b", "b", "after conflict");
    read(["checkout", "main"]);
    commit("f", "main", "main edit");
    await expect(
      run({
        kind: "batch",
        operation: "cherry-pick",
        plan: await loadBatchPlan(git(), [first, second]),
        mainline: 0
      })
    ).rejects.toThrow();
    const operation = await loadOperation(git());
    expect(operation?.kind).toBe("cherry-pick");
    fs.writeFileSync(path.join(repo, "f"), "resolved");
    read(["add", "f"]);
    await run({ kind: "recover", operation: operation!, resolution: "continue" });
    expect(read(["log", "-1", "--format=%s"])).toBe("after conflict");
    expect(await loadOperation(git())).toBeNull();
  });

  it("accepts a mainline for a batch mixing merge and ordinary commits", async () => {
    const base = read(["rev-parse", "HEAD"]);
    read(["checkout", "-b", "side"]);
    commit("side", "side", "side");
    read(["checkout", "-b", "topic", base]);
    commit("topic", "topic", "topic");
    read(["merge", "--no-ff", "--no-edit", "side"]);
    const merge = read(["rev-parse", "HEAD"]);
    const normal = commit("normal", "normal", "normal");
    read(["checkout", "main"]);
    await run({
      kind: "batch",
      operation: "cherry-pick",
      plan: await loadBatchPlan(git(), [merge, normal]),
      mainline: 1
    });
    expect(fs.existsSync(path.join(repo, "side"))).toBe(true);
    expect(fs.existsSync(path.join(repo, "normal"))).toBe(true);
  });

  it("rejects a batch after HEAD changes", async () => {
    const target = commit("a", "a", "a");
    const plan = await loadBatchPlan(git(), [target]);
    commit("b", "b", "b");
    await expect(run({ kind: "batch", operation: "revert", plan, mainline: 0 })).rejects.toThrow();
  });

  /** The commits after `base` as Arrange Fixup / Squash Commits puts them. */
  async function arranged(base: string) {
    const data = await repositoryQuery(git(), { kind: "rebasePlan", base, autosquash: true });
    if (data.kind !== "rebasePlan") {
      throw new Error("No plan");
    }
    return data.plan.entries.map((entry) => [entry.action, entry.message]);
  }

  it("creates a staged fixup and autosquashes it into the selected commit", async () => {
    const base = read(["rev-parse", "HEAD"]);
    const target = commit("a", "a", "target change");
    commit("b", "b", "unrelated change");
    fs.writeFileSync(path.join(repo, "a"), "fixed");
    read(["add", "a"]);
    await run({ kind: "fixup", plan: await loadStagedPlan(git(), target) });
    expect(read(["log", "-1", "--format=%s"])).toBe("fixup! target change");
    const data = await repositoryQuery(git(), { kind: "rebasePlan", base, autosquash: true });
    if (data.kind !== "rebasePlan") {
      throw new Error("No plan");
    }
    expect(data.plan.entries.map((entry) => entry.action)).toEqual(["pick", "fixup", "pick"]);
    await run({ kind: "interactiveRebase", plan: data.plan });
    expect(read(["rev-list", "--count", base + "..HEAD"])).toBe("2");
    expect(read(["log", "--reverse", "--format=%s", base + "..HEAD"])).toBe(
      "target change\nunrelated change"
    );
    expect(fs.readFileSync(path.join(repo, "a"), "utf8")).toBe("fixed");
  });

  it("lists a staged submodule for a fixup even when it is left out of diffs", async () => {
    const child = makeRepo();
    dirs.push(child);
    read(["-c", "protocol.file.allow=always", "submodule", "add", "-q", child, "module"]);
    read(["commit", "-q", "-m", "module"]);
    read(["config", "submodule.module.ignore", "all"]);
    commit("g", "g", "later", path.join(repo, "module"));
    read(["add", "--", "module"]);
    const plan = await loadStagedPlan(git(), "HEAD");
    expect(plan.files).toEqual(["module"]);
    await run({ kind: "fixup", plan });
    expect(read(["log", "-1", "--format=%s"])).toBe("fixup! module");
  });

  it("arranges the fixup of a commit whose subject takes two lines", async () => {
    const base = read(["rev-parse", "HEAD"]);
    const target = commit("a", "a", "Fix the parser\nand the lexer\n\nbody");
    commit("b", "b", "unrelated change");
    fs.writeFileSync(path.join(repo, "a"), "fixed");
    read(["add", "a"]);
    await run({ kind: "fixup", plan: await loadStagedPlan(git(), target) });
    expect(read(["log", "-1", "--format=%s"])).toBe("fixup! Fix the parser and the lexer");
    expect(await arranged(base)).toEqual([
      ["pick", "Fix the parser\nand the lexer\n\nbody"],
      ["fixup", "fixup! Fix the parser and the lexer"],
      ["pick", "unrelated change"]
    ]);
  });

  it("arranges a fixup of a fixup, and one with text right below its subject", async () => {
    const base = read(["rev-parse", "HEAD"]);
    commit("a", "1", "Fix the parser");
    commit("b", "b", "unrelated change");
    commit("a", "2", "fixup! fixup! Fix the parser");
    commit("a", "3", "squash! Fix the parser\nwhy it was wrong");
    expect(await arranged(base)).toEqual([
      ["pick", "Fix the parser"],
      ["fixup", "fixup! fixup! Fix the parser"],
      ["squash", "squash! Fix the parser\nwhy it was wrong"],
      ["pick", "unrelated change"]
    ]);
  });

  it("puts a fixup of a fixup after the one it names when that is there", async () => {
    const base = read(["rev-parse", "HEAD"]);
    commit("a", "1", "Fix the parser");
    commit("b", "b", "unrelated change");
    commit("a", "2", "fixup! Fix the parser");
    commit("c", "c", "another change");
    commit("a", "3", "fixup! fixup! Fix the parser");
    expect(await arranged(base)).toEqual([
      ["pick", "Fix the parser"],
      ["fixup", "fixup! Fix the parser"],
      ["fixup", "fixup! fixup! Fix the parser"],
      ["pick", "unrelated change"],
      ["pick", "another change"]
    ]);
  });

  it("rejects a fixup when the index changes after its preview", async () => {
    fs.writeFileSync(path.join(repo, "f"), "first");
    read(["add", "f"]);
    const plan = await loadStagedPlan(git(), "HEAD");
    fs.writeFileSync(path.join(repo, "f"), "second");
    read(["add", "f"]);
    await expect(run({ kind: "fixup", plan })).rejects.toThrow("changed");
  });
});

describe("workspace overview", () => {
  it("shows nested, moved and uninitialized submodules and initializes their recorded revisions", async () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    const child = makeRepo();
    const nested = makeRepo();
    dirs.push(child, nested);
    read(["submodule", "add", nested, "nested module"], child);
    read(["commit", "-am", "nested"], child);
    read(["submodule", "add", child, "module"]);
    read(["commit", "-am", "module"]);
    const initial = await loadWorkspace([repo, path.join(repo, "module")], "git");
    expect(initial).toHaveLength(3);
    expect(initial.find((entry) => entry.submodulePath === "nested module")?.initialized).toBe(
      false
    );
    const module = initial.find((entry) => entry.submodulePath === "module")!;
    await run({
      kind: "submodule",
      operation: "initialize",
      path: "module",
      recorded: module.recorded!
    });
    expect((await loadWorkspace([repo], "git")).every((entry) => entry.initialized)).toBe(true);
    read(["checkout", "HEAD^"], path.join(repo, "module"));
    const moved = (await loadWorkspace([repo], "git")).find(
      (entry) => entry.submodulePath === "module"
    )!;
    expect(moved.head).not.toBe(moved.recorded);
    await run({
      kind: "submodule",
      operation: "update",
      path: "module",
      recorded: moved.recorded!
    });
    expect(read(["rev-parse", "HEAD"], path.join(repo, "module"))).toBe(moved.recorded);
    const childGit = read(["rev-parse", "--absolute-git-dir"], path.join(repo, "module"));
    fs.writeFileSync(path.join(childGit, "MERGE_HEAD"), moved.recorded! + "\n");
    await expect(
      run({ kind: "submodule", operation: "update", path: "module", recorded: moved.recorded! })
    ).rejects.toThrow("progress");
    fs.rmSync(path.join(childGit, "MERGE_HEAD"));
    await run({ kind: "submodule", operation: "sync", path: "module", recorded: moved.recorded! });
    await expect(
      run({ kind: "submodule", operation: "update", path: "module", recorded: "0".repeat(40) })
    ).rejects.toThrow("changed");
  });

  it("refuses to update a submodule away from commits made on its detached HEAD", async () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    const child = makeRepo();
    dirs.push(child);
    read(["submodule", "add", child, "module"]);
    read(["commit", "-am", "module"]);
    const module = path.join(repo, "module");
    // As an update leaves a submodule: HEAD detached at the recorded commit.
    read(["checkout", "-q", "--detach"], module);
    read(["config", "user.name", "T"], module);
    read(["config", "user.email", "t@t.com"], module);
    const work = commit("work", "local", "work in the submodule", module);
    const entry = (await loadWorkspace([repo], "git")).find(
      (item) => item.submodulePath === "module"
    )!;
    expect(entry.head).toBe(work);
    const update = () =>
      run({ kind: "submodule", operation: "update", path: "module", recorded: entry.recorded! });

    await expect(update()).rejects.toThrow(/Create a branch/);
    expect(read(["rev-parse", "HEAD"], module)).toBe(work);

    // On a branch the commit is kept, and the update goes ahead.
    read(["branch", "kept"], module);
    await update();
    expect(read(["rev-parse", "HEAD"], module)).toBe(entry.recorded);
    expect(read(["rev-parse", "kept"], module)).toBe(work);

    // A HEAD that a checkout put at a commit no branch has holds no work of its own.
    read(["checkout", "-q", "--detach", work], module);
    read(["branch", "-D", "kept"], module);
    await update();
    expect(read(["rev-parse", "HEAD"], module)).toBe(entry.recorded);
  });

  describe("a submodule that was removed from its folder", () => {
    let module: string;
    let inner: string;
    const write = (file: string, contents: string) => {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), contents);
    };
    const initialize = () =>
      run({
        kind: "submodule",
        operation: "initialize",
        path: "module",
        recorded: read(["rev-parse", ":module"])
      });
    const deinit = (name: string, cwd = repo) =>
      read(["submodule", "deinit", "-q", "-f", "--", name], cwd);

    beforeEach(() => {
      vi.stubEnv("GIT_CONFIG_COUNT", "1");
      vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
      vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
      const [child, nested] = [makeRepo(), makeRepo()];
      dirs.push(child, nested);
      commit("file", "nested", "file", nested);
      commit("file", "child", "file", child);
      fs.mkdirSync(path.join(child, "folder"));
      commit("folder/file", "child", "folder", child);
      read(["submodule", "add", "--name", "other name", nested, "inner"], child);
      read(["commit", "-m", "inner"], child);
      read(["submodule", "add", child, "module"]);
      read(["submodule", "update", "--init", "--recursive"]);
      read(["commit", "-m", "module"]);
      module = path.join(repo, "module");
      inner = path.join(module, "inner");
    });

    it.each([
      ["a changed file", "module/file", "module/file"],
      ["a file where a folder goes", "module/folder", "module/folder"],
      ["a folder where a file goes", "module/file/mine", "module/file/"],
      ["a folder of folders where a file goes", "module/file/deep/mine", "module/file/"],
      ["a file where a submodule goes", "module/inner", "module/inner"],
      ["a changed file of a submodule in it", "module/inner/file", "module/inner/file"]
    ])("is not initialized over %s", async (_what, file, named) => {
      deinit("module");
      write(file, "mine");
      await expect(initialize()).rejects.toThrow(
        `Files are in the way of the submodule module: ${named}. Move or delete them first.`
      );
      expect(fs.readFileSync(path.join(repo, file), "utf8")).toBe("mine");
      expect(read(["submodule", "status"])).toMatch(/^-/);

      // The folders that stay where a file goes are empty now and do not matter.
      fs.rmSync(path.join(repo, file));
      await initialize();
      expect(fs.readFileSync(path.join(module, "file"), "utf8")).toBe("child");
      expect(fs.readFileSync(path.join(inner, "file"), "utf8")).toBe("nested");
    });

    it("is not initialized over a file where a submodule goes that .gitmodules does not name", async () => {
      read(["rm", "-q", "--cached", ".gitmodules"], module);
      read(["commit", "-m", "without .gitmodules"], module);
      read(["commit", "-am", "module"]);
      deinit("module");
      write("module/inner", "mine");
      await expect(initialize()).rejects.toThrow("module/inner. Move");
      expect(fs.readFileSync(inner, "utf8")).toBe("mine");
    });

    it("is initialized beside files that lose nothing", async () => {
      deinit("module");
      write("module/file", "child");
      write("module/mine", "mine");
      write("module/inner/file", "nested");
      write("module/inner/mine", "mine");
      await initialize();
      expect(read(["submodule", "status", "--recursive"])).not.toMatch(/^[-+]/m);
      for (const folder of [module, inner]) {
        expect(fs.readFileSync(path.join(folder, "mine"), "utf8")).toBe("mine");
        const status = ["status", "--porcelain", "-uall", "--ignore-submodules=untracked"];
        expect(read(status, folder)).toBe("?? mine");
      }
    });

    it("is not initialized over a file when it is inside one that stays", async () => {
      deinit("inner", module);
      write("module/inner/file", "mine");
      await expect(initialize()).rejects.toThrow("module/inner/file");
      expect(fs.readFileSync(path.join(inner, "file"), "utf8")).toBe("mine");

      write("module/inner/file", "nested");
      await initialize();
      expect(read(["submodule", "status", "--recursive"])).not.toMatch(/^[-+]/m);
    });

    it("fetches its commit first, which tells what is in the way", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      const record = (hash: string) =>
        read(["update-index", "--cacheinfo", `160000,${hash},module`]);
      record(commit("later", "later", "later", source));
      deinit("module");
      write("module/later", "mine");
      await expect(initialize()).rejects.toThrow("module/later. Move");
      expect(fs.readFileSync(path.join(module, "later"), "utf8")).toBe("mine");

      fs.renameSync(path.join(module, "later"), path.join(module, "mine"));
      await initialize();
      expect(fs.readFileSync(path.join(module, "later"), "utf8")).toBe("later");
      expect(fs.readFileSync(path.join(module, "mine"), "utf8")).toBe("mine");

      // The submodule in it is initialized again, in another folder.
      deinit("inner", module);
      read(["mv", "inner", "moved"], source);
      read(["commit", "-m", "move"], source);
      record(read(["rev-parse", "HEAD"], source));
      write("module/moved/file", "mine");
      await expect(initialize()).rejects.toThrow("module/moved/file. Move");
      expect(fs.readFileSync(path.join(module, "moved", "file"), "utf8")).toBe("mine");
    });

    it("fetches a commit that no branch has from a remote that is not called origin", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      read(["config", "uploadpack.allowAnySHA1InWant", "true"], source);
      const recorded = commit("later", "later", "later", source);
      read(["reset", "-q", "--hard", "HEAD^"], source);
      read(["update-index", "--cacheinfo", `160000,${recorded},module`]);
      read(["remote", "rename", "origin", "upstream"], module);
      fs.writeFileSync(path.join(repo, ".git", "modules", "module", "info", "exclude"), "later\n");
      write("module/later", "mine");
      await expect(initialize()).rejects.toThrow("module/later. Move");
      expect(fs.readFileSync(path.join(module, "later"), "utf8")).toBe("mine");
    });

    it("fetches in one submodule after the other", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.other name.url"], module);
      read(["submodule", "add", source, "second"], module);
      read(["commit", "-m", "second"], module);
      const later = commit("later", "later", "later", source);
      for (const name of ["inner", "second"]) {
        read(["update-index", "--cacheinfo", `160000,${later},${name}`], module);
      }
      read(["commit", "-m", "later"], module);
      const recorded = read(["rev-parse", "HEAD"], module);
      read(["branch", "newer"], module);
      read(["add", "module"]);
      read(["reset", "-q", "--hard", "HEAD^"], module);
      // This server turns away a second connection while it answers the first.
      const busy = path.join(source, "busy").replaceAll("\\", "/");
      const server = path.join(source, "server").replaceAll("\\", "/");
      fs.writeFileSync(
        server,
        `mkdir "${busy}" || exit 1\nsleep 0.5\ngit upload-pack "$@"\nrmdir "${busy}"\n`
      );
      for (const folder of [inner, path.join(module, "second")]) {
        read(["config", "remote.origin.uploadpack", `sh "${server}"`], folder);
        const directory = read(["rev-parse", "--absolute-git-dir"], folder);
        fs.writeFileSync(path.join(directory, "info", "exclude"), "later\n");
        fs.writeFileSync(path.join(folder, "later"), "mine");
      }
      await expect(
        run({ kind: "submodule", operation: "update", path: "module", recorded })
      ).rejects.toThrow("module: module/inner/later, module/second/later. Move");
    });

    it("does not fetch its commit over a protocol that Git refuses for submodules", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      const recorded = commit("later", "later", "later", source);
      read(["update-index", "--cacheinfo", `160000,${recorded},module`]);
      vi.stubEnv("GIT_CONFIG_VALUE_0", "user");
      await expect(initialize()).rejects.toThrow("'file'");
      expect(() => read(["cat-file", "-e", recorded], module)).toThrow();
    });

    it("is not initialized over any file while its commit cannot be fetched", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      const recorded = commit("later", "later", "later", source);
      read(["update-index", "--cacheinfo", `160000,${recorded},module`]);
      deinit("module");
      write("module/mine", "mine");
      fs.renameSync(path.join(source, ".git"), path.join(source, "gone"));
      await expect(initialize()).rejects.toThrow("module/mine. Move");

      fs.renameSync(path.join(source, "gone"), path.join(source, ".git"));
      await initialize();
      expect(fs.readFileSync(path.join(module, "later"), "utf8")).toBe("later");
    });

    it("is not updated over a file that Git ignores", async () => {
      const recorded = commit("settings", "theirs", "settings", module);
      read(["branch", "kept"], module);
      read(["commit", "-am", "settings"]);
      read(["rm", "-q", "--cached", "settings"], module);
      const head = commit(".gitignore", "settings\n", "stop tracking settings", module);
      read(["branch", "newer"], module);
      write("module/settings", "mine");
      const update = () =>
        run({ kind: "submodule", operation: "update", path: "module", recorded });
      await expect(update()).rejects.toThrow("module/settings. Move");
      expect(fs.readFileSync(path.join(module, "settings"), "utf8")).toBe("mine");
      expect(read(["rev-parse", "HEAD"], module)).toBe(head);

      // Git leaves a submodule that is at the recorded commit already as it is.
      read(["commit", "-am", "newer"]);
      await run({ kind: "submodule", operation: "update", path: "module", recorded: head });
      expect(fs.readFileSync(path.join(module, "settings"), "utf8")).toBe("mine");
    });

    it.each([
      ["", "module/libs/new"],
      [" above it", "module/libs"]
    ])(
      "is not updated over an ignored file where a submodule in it goes%s",
      async (_where, file) => {
        commit(".gitignore", "libs\n", "ignore libs", module);
        const head = read(["rev-parse", "HEAD"], module);
        const link = read(["rev-parse", "HEAD:inner"], module);
        read(["update-index", "--add", "--cacheinfo", `160000,${link},libs/new`], module);
        read(["commit", "-m", "new"], module);
        const recorded = read(["rev-parse", "HEAD"], module);
        read(["branch", "newer"], module);
        read(["add", "module"]);
        read(["reset", "-q", "--hard", head], module);
        fs.rmSync(path.join(module, "libs"), { recursive: true, force: true });
        write(file, "mine");
        await expect(
          run({ kind: "submodule", operation: "update", path: "module", recorded })
        ).rejects.toThrow(`module: ${file}. Move`);
        expect(fs.readFileSync(path.join(repo, file), "utf8")).toBe("mine");
        expect(read(["rev-parse", "HEAD"], module)).toBe(head);
      }
    );

    it("is initialized over a large file cut short without holding it in memory", async () => {
      const size = 64 * 1024 * 1024;
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      const recorded = commit("large", "0".repeat(size), "large", source);
      read(["update-index", "--cacheinfo", `160000,${recorded},module`]);
      deinit("module");
      write("module/large", "0".repeat(size - 1));
      const held = () => process.memoryUsage().arrayBuffers;
      const before = held();
      let most = 0;
      const timer = setInterval(() => (most = Math.max(most, held() - before)), 1);
      try {
        await initialize();
      } finally {
        clearInterval(timer);
      }
      expect(fs.statSync(path.join(module, "large")).size).toBe(size);
      expect(most).toBeLessThan(size / 4);
    });

    it("is updated to a commit that has submodules in place of files", async () => {
      const source = read(["config", "--file", ".gitmodules", "submodule.module.url"]);
      const nested = read(["config", "--file", ".gitmodules", "submodule.other name.url"], source);
      const before = read(["rev-parse", "HEAD"], source);
      read(["rm", "-q", "-r", "file", "folder"], source);
      read(["submodule", "add", nested, "file"], source);
      read(["submodule", "add", nested, "folder"], source);
      read(["commit", "-m", "submodules"], source);
      const recorded = read(["rev-parse", "HEAD"], source);
      read(["update-index", "--cacheinfo", `160000,${recorded},module`]);

      // Git removes the files that it tracks there itself, but not others beside them.
      write("module/folder/mine/file", "mine");
      await expect(initialize()).rejects.toThrow(": module/folder/mine/. Move");
      expect(read(["rev-parse", "HEAD"], module)).toBe(before);
      fs.rmSync(path.join(module, "folder", "mine"), { recursive: true });
      await initialize();
      expect(read(["submodule", "status", "--recursive"])).not.toMatch(/^[-+]/m);
      expect(fs.readFileSync(path.join(module, "folder", "file"), "utf8")).toBe("nested");

      // The submodules have been cloned now, and hold other text than the files that come back.
      deinit("file", module);
      deinit("folder", module);
      read(["checkout", "-q", before], module);
      await initialize();
      expect(read(["submodule", "status", "--recursive"])).not.toMatch(/^[-+]/m);
      expect(fs.readFileSync(path.join(module, "folder", "file"), "utf8")).toBe("nested");
    });

    it("names what stands in its folder when it was never cloned", async () => {
      deinit("module");
      const options = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 };
      fs.rmSync(path.join(repo, ".git", "modules"), options);
      write("module/folder/mine", "mine");
      await expect(initialize()).rejects.toThrow("module/folder/.");
    });
  });

  it("deletes only what a failed submodule update has cloned itself", async () => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    const child = makeRepo();
    dirs.push(child);
    read(["submodule", "add", child, "modules/lib"]);
    read(["commit", "-m", "lib"]);
    const update = (module: string) =>
      run({
        kind: "submodule",
        operation: "update",
        path: module,
        recorded: read(["rev-parse", ":" + module])
      });
    const record = (commitId: string, module: string) =>
      read(["update-index", "--add", "--cacheinfo", `160000,${commitId},${module}`]);

    // A person began a repository where the submodule's new version has a submodule of its own.
    const own = path.join(repo, "modules", "lib", "own");
    read(["init", "-q", own]);
    read(["config", "my.setting", "kept"], own);
    read(["config", "--file", ".gitmodules", "submodule.own.path", "own"], child);
    read(["config", "--file", ".gitmodules", "submodule.own.url", child], child);
    read(["add", ".gitmodules"], child);
    const first = read(["rev-parse", "HEAD"], child);
    read(["update-index", "--add", "--cacheinfo", `160000,${first},own`], child);
    read(["commit", "-m", "own"], child);
    record(read(["rev-parse", "HEAD"], child), "modules/lib");
    await expect(update("modules/lib")).rejects.toThrow("modules/lib/own");
    expect(read(["config", "my.setting"], own)).toBe("kept");

    // Only the reflog still leads to the commits of a submodule that was removed from its folder.
    const made = path.join(repo, "made");
    read(["init", "-q", made]);
    const work = commit("work", "work", "work", made);
    read(["config", "--file", ".gitmodules", "submodule.made.path", "made"]);
    read(["config", "--file", ".gitmodules", "submodule.made.url", child]);
    record("1".repeat(work.length), "made");
    read(["submodule", "absorbgitdirs", "made"]);
    read(["update-ref", "-d", "refs/heads/main"], made);
    fs.rmSync(made, { recursive: true });
    await expect(update("made")).rejects.toThrow("made");
    const directory = path.join(repo, ".git", "modules", "made");
    expect(fs.readFileSync(path.join(directory, "logs", "HEAD"), "utf8")).toContain(work);
  });
});
