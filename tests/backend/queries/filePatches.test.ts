import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { loadAbsorbPlan } from "@/backend/queries/absorb";
import { loadSplitPlan } from "@/backend/queries/splitCommit";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";

const repo = freshRepo();
const client = () => createGit(repo(), "git");
const read = (...args: string[]) => gitOutput(args, repo());
afterEach(() => {
  vi.unstubAllEnvs();
});

type File = { mode?: string; content?: string | Buffer; commit?: string };
/** Put exactly these files into the index, whatever names and modes the disk could hold. */
function stage(files: Record<string, File>) {
  git(["read-tree", "--empty"], repo());
  const records = Object.entries(files).map(([name, { mode = "100644", content = "", commit }]) => {
    const hash =
      commit ??
      execFileSync("git", ["hash-object", "-w", "--stdin"], { cwd: repo(), input: content })
        .toString()
        .trim();
    return `${mode} ${hash}\t${name}\0`;
  });
  execFileSync("git", ["update-index", "-z", "--index-info"], {
    cwd: repo(),
    input: records.join("")
  });
}
const lines = (...changed: string[]) =>
  Array.from({ length: 20 }, (_, i) => (i === 2 ? changed[0] : i === 15 ? changed[1] : `l${i}`))
    .join("\n")
    .concat("\n");

// Windows allows neither line breaks nor quotes in a name.
const ODD = process.platform === "win32" ? ["na me", "q'é"] : ["na\ndiff --git a/x b/x\nme", 'q"é'];
/** Text files among everything else that a patch may show in a form of its own. */
const OLD: Record<string, File> = {
  "a.txt": { content: lines("a 1", "a 2") },
  bin: { content: Buffer.from([0, 1, 2]) },
  exec: { content: lines("e 1", "e 2") },
  gone: { content: "gone\n" },
  link: { mode: "120000", content: "one" },
  mode: { content: "same\n" },
  module: { mode: "160000", commit: "1".repeat(40) },
  [ODD[0]!]: { content: lines("n 1", "n 2") },
  old: { content: "moved\nas\nit\nis\n" },
  [ODD[1]!]: { content: lines("q 1", "q 2") },
  type: { content: "text\n" },
  "z/z.txt": { content: lines("diff --git a/x b/x", "z 2") }
};
const { gone: _gone, old, ...kept } = OLD;
const NEW: Record<string, File> = {
  ...kept,
  "a.txt": { content: lines("A 1", "A 2") },
  added: { content: "added\n" },
  bin: { content: Buffer.from([0, 3, 2]) },
  exec: { mode: "100755", content: lines("E 1", "E 2") },
  link: { mode: "120000", content: "two" },
  mode: { mode: "100755", content: "same\n" },
  module: { mode: "160000", commit: "2".repeat(40) },
  moved: old!,
  [ODD[0]!]: { content: lines("N 1", "N 2") },
  [ODD[1]!]: { content: lines("Q 1", "Q 2") },
  type: { mode: "120000", content: "text" },
  "z/z.txt": { content: lines("Z 1", "diff --git a/y b/y") }
};
const TEXTS: Array<[string, string[], string[]]> = [
  ["a.txt", ["a 1", "a 2"], ["A 1", "A 2"]],
  [ODD[0]!, ["n 1", "n 2"], ["N 1", "N 2"]],
  [ODD[1]!, ["q 1", "q 2"], ["Q 1", "Q 2"]],
  ["z/z.txt", ["diff --git a/x b/x", "z 2"], ["Z 1", "diff --git a/y b/y"]]
];
/** Settings that change what `git diff` shows for one kind of file, or in what order. */
const SETTINGS = [
  ["no setting", []],
  ["submodules shown as a log", [["diff.submodule", "log"]]],
  ["submodules shown as a diff", [["diff.submodule", "diff"]]],
  ["submodules ignored", [["diff.ignoreSubmodules", "all"]]],
  [
    "another order and no prefixes",
    [
      ["diff.noprefix", "true"],
      ["diff.orderFile", ".git/order"]
    ]
  ]
] as const;

describe.each(SETTINGS)("a change of every kind of file with %s", (_, settings) => {
  function change() {
    fs.writeFileSync(path.join(repo(), ".git", "order"), "z/*\nq*\nbin\n");
    settings.forEach(([key, value]) => git(["config", key, value], repo()));
    git(["checkout", "-q", "-b", "topic"], repo());
    stage(OLD);
    git(["commit", "-q", "-m", "old"], repo());
    stage(NEW);
  }

  it("gives each text file to split its own hunks", async () => {
    change();
    git(["commit", "-q", "-m", "new"], repo());
    const plan = await loadSplitPlan(client(), "HEAD");
    const byPath = new Map(plan.files.map((file) => [file.path, file.hunks]));
    expect([...byPath.keys()].toSorted()).toEqual(
      [...Object.keys(NEW), "gone"].toSorted((a, b) => (a < b ? -1 : 1))
    );
    for (const [name, before, after] of TEXTS) {
      expect(byPath.get(name)?.map((hunk) => hunk.lines)).toEqual(
        before.map((line, index) => [`-${line}`, `+${after[index]}`])
      );
      byPath.delete(name);
    }
    // Everything else goes whole.
    expect([...byPath.values()].every((hunks) => hunks === null)).toBe(true);
  });

  it("gives each staged text file its own hunks to absorb", async () => {
    change();
    const target = read("rev-parse", "HEAD");
    const plan = await loadAbsorbPlan(client());
    expect(plan.targets.map((item) => item.hash)).toEqual([target]);
    const hunks = plan.targets[0]!.hunks.map((hunk) => [hunk.path, hunk.oldStart, hunk.oldLines]);
    expect(hunks.toSorted()).toEqual(
      TEXTS.flatMap(([name]) => [
        [name, 3, 1],
        [name, 16, 1]
      ]).toSorted()
    );
    expect(Object.fromEntries(plan.left.map((item) => [item.path, item.reason]))).toEqual({
      added: "added",
      bin: "binary",
      exec: "special",
      gone: "deleted",
      link: "special",
      mode: "special",
      module: "special",
      moved: "renamed",
      type: "special"
    });
  });
});

describe("the Git processes started", () => {
  /** How many Git processes `run` starts, those Git itself starts included. */
  async function processes(run: () => Promise<unknown>) {
    const trace = path.join(repo(), ".git", "trace");
    vi.stubEnv("GIT_TRACE2_EVENT", trace);
    await run();
    vi.unstubAllEnvs();
    const count = fs.readFileSync(trace, "utf8").split('"event":"cmd_name"').length - 1;
    fs.rmSync(trace);
    return count;
  }
  /** A commit `count` files wide that changes two places in each, on a branch of its own. */
  function wide(count: number) {
    const files = (...changed: string[]) =>
      Object.fromEntries(
        Array.from({ length: count }, (_, i) => [`f${i}`, { content: lines(...changed) }])
      );
    git(["checkout", "-q", "-f", "-B", "topic", "main"], repo());
    stage(files("1", "2"));
    git(["commit", "-q", "-m", "old"], repo());
    stage(files("one", "two"));
  }

  it("do not grow with the files of a commit to split", async () => {
    const counts: number[] = [];
    for (const count of [2, 12]) {
      wide(count);
      git(["commit", "-q", "-m", "new"], repo());
      // eslint-disable-next-line no-await-in-loop -- Processes are counted one plan at a time.
      counts.push(await processes(() => loadSplitPlan(client(), "HEAD")));
    }
    expect(counts[1]).toBe(counts[0]);
  });

  it("are one blame more for each staged file to absorb", async () => {
    const counts: number[] = [];
    for (const count of [2, 12]) {
      wide(count);
      // eslint-disable-next-line no-await-in-loop -- Processes are counted one plan at a time.
      counts.push(await processes(() => loadAbsorbPlan(client())));
    }
    expect(counts[1]).toBe(counts[0]! + 10);
  });

  it("are one more for each commit after the one that is split", async () => {
    const counts: number[] = [];
    for (const count of [2, 12]) {
      git(["checkout", "-q", "-f", "-B", "topic", "main"], repo());
      stage({ a: { content: "a" }, b: { content: "b" }, f: { content: "x" } });
      git(["commit", "-q", "-m", "target"], repo());
      const target = read("rev-parse", "HEAD");
      for (let i = 0; i < count; i++) {
        git(["commit", "-q", "--allow-empty", "-m", `later ${i}`], repo());
      }
      // eslint-disable-next-line no-await-in-loop -- Processes are counted one split at a time.
      const plan = await loadSplitPlan(client(), target);
      counts.push(
        // eslint-disable-next-line no-await-in-loop
        await processes(() =>
          runRepositoryAction(client(), {
            kind: "splitCommit",
            plan,
            messages: ["a", "b"],
            assignment: [0, 1]
          })
        )
      );
      expect(read("rev-list", "--count", "main..HEAD")).toBe(String(count + 2));
    }
    expect(counts[1]).toBe(counts[0]! + 10);
  });
});
