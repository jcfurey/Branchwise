import { chmodSync, existsSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import path from "node:path";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { createGit, type GitClient } from "@/backend/gitClient";
import type { DiffRequest } from "@/types";
import { createZed, findZed, type Zed } from "@/window/zed";

import { onWindows, run, sandbox } from "@tests/backend/sandbox";

const box = sandbox();
let repo: string;
let git: GitClient;
let folder: string;
let asked: string;
let zed: Zed;

/** An executable that writes down what it is asked to open, one argument to a line. */
function standIn(script = `printf '%s\\n' "$@" > "${asked}"`) {
  const command = path.join(box.folder(), "zed");
  writeFileSync(command, `#!/bin/sh\n${script}\n`);
  chmodSync(command, 0o755);
  return command;
}

beforeEach(() => {
  repo = box.repo();
  git = createGit(repo, "git");
  folder = path.join(box.folder(), "opened");
  asked = path.join(box.folder(), "asked");
  zed = createZed({ command: onWindows ? "zed" : standIn(), folder });
});

const opened = () => readFileSync(asked, "utf8").split("\n").slice(0, -1);
const read = (file: string | undefined) => readFileSync(file!, "utf8");
const commit = (message: string) => {
  run(repo, "add", "--all");
  run(repo, "commit", "-q", "-m", message);
  return run(repo, "rev-parse", "HEAD");
};
const write = (name: string, text: string) => {
  mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
  writeFileSync(path.join(repo, name), text);
};

// A shell script stands in for Zed, which Windows cannot run.
describe.skipIf(onWindows)("with a stand-in for Zed", () => {
  const request = (commitHash: string, type: DiffRequest["type"], file = "f"): DiffRequest => ({
    repo,
    commitHash,
    oldFilePath: file,
    newFilePath: file,
    type
  });

  it("opens a commit's file beside the one before", async () => {
    write("f", "y");
    const hash = commit("change");
    await zed.openCommitDiff(git, request(hash, "M"));
    const [option, before, after, ...rest] = opened();
    expect([option, rest]).toEqual(["--diff", []]);
    expect([read(before), read(after)]).toEqual(["x", "y"]);
    expect(path.basename(before!)).toBe("f");
    expect(path.basename(path.dirname(after!))).toContain(hash.slice(0, 8));
  });

  it("opens an added or deleted file beside an empty one", async () => {
    write("new", "n");
    const added = commit("add");
    await zed.openCommitDiff(git, request(added, "A", "new"));
    expect(opened().slice(1).map(read)).toEqual(["", "n"]);
    run(repo, "rm", "-q", "new");
    const deleted = commit("delete");
    await zed.openCommitDiff(git, request(deleted, "D", "new"));
    expect(opened().slice(1).map(read)).toEqual(["n", ""]);
  });

  it("opens the file on disk itself where a comparison is with the work tree", async () => {
    write("f", "changed");
    const workingPath = path.join(repo, "f");
    const left = run(repo, "rev-parse", "HEAD:f");
    await zed.openEffect(git, {
      kind: "workingTreeDiff",
      before: "f",
      after: "f",
      left,
      right: null,
      workingPath,
      staged: false
    });
    expect(read(opened()[1])).toBe("x");
    expect(opened()[2]).toBe(workingPath);
  });

  it("opens the first hundred files of a large commit and says that there are more", async () => {
    for (let index = 0; index < 103; index++) {
      write(`many/${index}`, String(index));
    }
    const right = commit("many");
    const files = Array.from({ length: 103 }, (_, index) => ({
      left: null,
      right,
      before: `many/${index}`,
      after: `many/${index}`
    }));
    await expect(zed.openEffect(git, { kind: "changes", title: "", files })).rejects.toThrow(
      "Only the first 100 of 103 changed files are open."
    );
    const shown = opened();
    expect(shown.filter((argument) => argument === "--diff")).toHaveLength(100);
    expect(read(shown.at(-1))).toBe("99");
  });

  it("opens each version of a picture by itself", async () => {
    write("a.png", "one");
    const left = commit("one");
    write("a.png", "two");
    const right = commit("two");
    const diff = { kind: "diff", before: "a.png", after: "a.png" } as const;
    await zed.openEffect(git, { ...diff, left, right });
    expect(opened().map(read)).toEqual(["one", "two"]);
    await zed.openEffect(git, { ...diff, left: null, right });
    expect(opened().map(read)).toEqual(["two"]);
  });

  it("writes nothing outside its folder, whatever Git calls a file", async () => {
    const blob = run(repo, "rev-parse", "HEAD:f");
    await zed.openEffect(git, {
      kind: "workingTreeDiff",
      before: "../../../../escape",
      after: "a/../../b\\..\\c:d/.. /e",
      left: blob,
      right: blob,
      workingPath: null,
      staged: true
    });
    const files = opened().slice(1);
    expect(files.map(read)).toEqual(["x", "x"]);
    for (const file of files) {
      expect(path.resolve(file)).toBe(file);
      expect(path.relative(folder, file)).not.toMatch(/^\.\.|[\\:]|(?:^|\/)\.\.?(?:\/|$)/);
    }
  });

  it("opens a file as it was, a file as it is, a conflict and a text", async () => {
    await zed.openEffect(git, { kind: "historicalFile", hash: "HEAD", path: "f" });
    expect(opened().map(read)).toEqual(["x"]);
    const file = path.join(repo, "f");
    await zed.openEffect(git, { kind: "workingFile", path: file });
    expect(opened()).toEqual([file]);
    await zed.openEffect(git, { kind: "conflict", path: file, status: "UU" });
    expect(opened()).toEqual([file]);
    await zed.openEffect(git, { kind: "document", text: "a patch" });
    expect(opened().map(read)).toEqual(["a patch"]);
    await expect(
      zed.openEffect(git, { kind: "conflict", path: file, status: "DD" })
    ).rejects.toThrow("Both sides deleted f.");
    await expect(zed.openEffect(git, { kind: "changes", title: "", files: [] })).rejects.toThrow(
      "There are no changed files to show."
    );
  });

  it("passes on what Zed says when it fails", async () => {
    const failing = createZed({ command: standIn("echo 'no display' >&2; exit 3"), folder });
    await expect(failing.openEffect(git, { kind: "workingFile", path: "/f" })).rejects.toThrow(
      "no display"
    );
  });
});

it("says how to get Zed's command when it is missing", async () => {
  const missing = createZed({ command: path.join(box.folder(), "zed"), folder });
  await expect(missing.openEffect(git, { kind: "workingFile", path: "/f" })).rejects.toThrow(
    "cli: install"
  );
});

it("removes what it wrote more than a day ago, and nothing newer", async () => {
  const [old, recent] = ["files-old", "files-new"].map((name) => path.join(folder, name));
  mkdirSync(old!, { recursive: true });
  mkdirSync(recent!);
  const before = Date.now() / 1000 - 25 * 60 * 60;
  utimesSync(old!, before, before);
  createZed({ command: "zed", folder });
  await vi.waitFor(() => expect(existsSync(old!)).toBe(false));
  expect(existsSync(recent!)).toBe(true);
});

it("finds Zed on the PATH under the names its packages use", () => {
  const bin = box.folder();
  const env = { PATH: [box.folder(), bin].join(path.delimiter) };
  expect(findZed("linux", env)).toBe("zed");
  writeFileSync(path.join(bin, "zeditor"), "");
  expect(findZed("linux", env)).toBe(path.join(bin, "zeditor"));
  writeFileSync(path.join(bin, "zed"), "");
  expect(findZed("linux", env)).toBe(path.join(bin, "zed"));
  writeFileSync(path.join(bin, "zed.exe"), "");
  expect(findZed("win32", env)).toBe(path.join(bin, "zed.exe"));
});
