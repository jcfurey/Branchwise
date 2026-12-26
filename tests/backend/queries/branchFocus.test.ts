import { execFileSync } from "node:child_process";
import { rmSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadBranchFocus, WHOLE_HISTORY_LIMIT } from "@/backend/queries/branchFocus";
import { repositoryQuery } from "@/backend/queries/repository";
import * as commands from "@/backend/utils/runGit";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

let repo: string;
let base: string;
let main: string;
let merged: string;
let side: string;
let tip: string;
const hash = () => execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo }).toString().trim();

beforeAll(() => {
  repo = makeRepo();
  base = hash();
  git(["checkout", "-b", "merged"], repo);
  git(["commit", "--allow-empty", "-m", "merged contribution"], repo);
  merged = hash();
  git(["checkout", "-b", "side", base], repo);
  git(["commit", "--allow-empty", "-m", "unmerged contribution"], repo);
  side = hash();
  git(["checkout", "main"], repo);
  git(["commit", "--allow-empty", "-m", "main line"], repo);
  main = hash();
  git(["merge", "--no-ff", "merged", "-m", "merge contribution"], repo);
  tip = hash();
  git(["update-ref", "refs/remotes/origin/main", tip], repo);
  git(["tag", "main", side], repo);
});

afterAll(() => rmSync(repo, { recursive: true, force: true }));

it("distinguishes direct, merged and unrelated history without requiring the tip or connecting rows", async () => {
  const before = hash();
  const result = await repositoryQuery(createGit(repo, "git"), {
    kind: "branchFocus",
    branch: "main",
    hashes: [base, merged, side, "*"]
  });
  expect(result).toEqual({ kind: "branchFocus", tip, direct: [base], merged: [merged] });
  expect(hash()).toBe(before);
});

it("handles remote refs and changes the direct line when focusing a merged branch", async () => {
  const remote = await repositoryQuery(createGit(repo, "git"), {
    kind: "branchFocus",
    branch: "remotes/origin/main",
    hashes: [tip, main, base, merged, side]
  });
  expect(remote).toEqual({ kind: "branchFocus", tip, direct: [tip, main, base], merged: [merged] });
  expect(
    await repositoryQuery(createGit(repo, "git"), {
      kind: "branchFocus",
      branch: "merged",
      hashes: [tip, main, base, merged, side]
    })
  ).toEqual({ kind: "branchFocus", tip: merged, direct: [merged, base], merged: [] });
});

it("follows a tag, annotated or not, and names no branch of the same name", async () => {
  git(["tag", "-a", "-m", "annotated", "annotated-side", side], repo);
  const status = () => gitOutput(["status", "--porcelain"], repo);
  const refs = () => gitOutput(["for-each-ref"], repo);
  const before = [status(), refs()];
  const hashes = [tip, main, base, merged, side];
  // The tag `main` names `side`, not the branch of the same name.
  const answers = await Promise.all(
    ["main", "annotated-side"].map((branch) =>
      repositoryQuery(createGit(repo, "git"), { kind: "branchFocus", branch, hashes, tag: true })
    )
  );
  for (const answer of answers) {
    expect(answer).toEqual({ kind: "branchFocus", tip: side, direct: [side, base], merged: [] });
  }
  await expect(
    repositoryQuery(createGit(repo, "git"), {
      kind: "branchFocus",
      branch: "merged",
      hashes,
      tag: true
    })
  ).rejects.toThrow();
  expect([status(), refs()]).toEqual(before);
  git(["tag", "-d", "annotated-side"], repo);
});

it.each(["missing", "main~1", "--all"])(
  "rejects invalid branch %s instead of colouring everything unrelated",
  async (branch) => {
    await expect(
      repositoryQuery(createGit(repo, "git"), {
        kind: "branchFocus",
        branch,
        hashes: [base]
      })
    ).rejects.toThrow();
  }
);

it("follows parent links despite skewed dates and sees a moved branch immediately", async () => {
  const tree = execFileSync("git", ["rev-parse", "HEAD^{tree}"], { cwd: repo }).toString().trim();
  function create(message: string, date: string, parents: string[]) {
    return execFileSync(
      "git",
      ["commit-tree", tree, ...parents.flatMap((parent) => ["-p", parent]), "-m", message],
      {
        cwd: repo,
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
      }
    )
      .toString()
      .trim();
  }
  const a = create("older timestamp child", "2001-01-01T00:00:00Z", [base]);
  const b = create("newer timestamp side", "2030-01-01T00:00:00Z", [base]);
  const merge = create("skewed merge", "2002-01-01T00:00:00Z", [a, b]);
  git(["update-ref", "refs/heads/skewed", merge], repo);
  const hashes = [base, a, b, merge, "*"];
  const query = { kind: "branchFocus" as const, branch: "skewed", hashes };
  expect(await repositoryQuery(createGit(repo, "git"), query)).toEqual({
    kind: "branchFocus",
    tip: merge,
    direct: [merge, a, base],
    merged: [b]
  });
  git(["update-ref", "refs/heads/skewed", b], repo);
  expect(await repositoryQuery(createGit(repo, "git"), query)).toEqual({
    kind: "branchFocus",
    tip: b,
    direct: [b, base],
    merged: []
  });
});

it("reclassifies newly available ancestry after a shallow repository is deepened", async () => {
  const shallow = makeRepo();
  try {
    rmSync(shallow, { recursive: true, force: true });
    git(
      ["clone", "--depth=1", "--no-tags", "--branch=main", pathToFileURL(repo).href, shallow],
      repo
    );
    const query = {
      kind: "branchFocus" as const,
      branch: "main",
      hashes: [tip, main, base, merged, side]
    };
    expect(await repositoryQuery(createGit(shallow, "git"), query)).toEqual({
      kind: "branchFocus",
      tip,
      direct: [tip],
      merged: []
    });
    git(["fetch", "--unshallow"], shallow);
    expect(await repositoryQuery(createGit(shallow, "git"), query)).toEqual({
      kind: "branchFocus",
      tip,
      direct: [tip, main, base],
      merged: [merged]
    });
  } finally {
    rmSync(shallow, { recursive: true, force: true });
  }
});

describe("a history over the limit", () => {
  const MERGED = 600;
  let long: string;
  const list = (...args: string[]) => gitOutput(["rev-list", ...args], long).split("\n");

  /**
   * More commits in a row than are read whole, then many short branches merged back into each
   * other in no order, with dates up to an hour apart from it. `main`, `busy` and `old` are
   * branches near its end, halfway and before the first merge.
   */
  beforeAll(() => {
    long = makeRepo();
    const line = WHOLE_HISTORY_LIMIT + 50;
    let seed = 7;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const stream: string[] = [];
    for (let mark = 1; mark <= line + MERGED; mark++) {
      const date = 1_600_000_000 + mark * 600 + random(3600);
      stream.push("commit refs/heads/main", `mark :${mark}`, `committer T <t@t.com> ${date} +0000`);
      stream.push("data 0");
      if (mark > 1) {
        const near = mark > line ? 1 + random(6) : 1;
        stream.push(`from :${mark - near}`);
        const other = mark - near - 1 - random(20);
        if (mark > line && random(3) === 0) {
          stream.push(`merge :${other}`);
        }
      }
      stream.push("");
    }
    const last = line + MERGED;
    stream.push(`reset refs/heads/busy`, `from :${last - MERGED / 2}`, "");
    stream.push(`reset refs/heads/old`, `from :${line - 5}`, "");
    for (let index = 1; index < 6; index++) {
      stream.push(`reset refs/heads/end-${index}`, `from :${last - index}`, "");
    }
    execFileSync("git", ["fast-import", "--quiet", "--force"], {
      cwd: long,
      input: stream.join("\n") + "\n"
    });
  });

  afterAll(() => rmSync(long, { recursive: true, force: true }));

  it("answers for any page as the whole history does", async () => {
    const all = list("--date-order", "--branches");
    const pages = [
      all.slice(0, 300),
      all.slice(0, 500),
      // Rows far apart, more of them than one command can name.
      all.filter((_, index) => index % 9 === 3),
      all.slice(MERGED - 100, MERGED + 200),
      // A search finds rows far from each other, and the page can hold rows the clone lacks.
      ["*", "1".repeat(40), ...all.filter((_, index) => index % 40 === 3)],
      ["*"]
    ];
    for (const branch of ["main", "busy", "old"]) {
      const ancestors = new Set(list(branch));
      const line = list("--first-parent", branch);
      const lineSet = new Set(line);
      for (const page of pages) {
        // One at a time, so that a wrong answer names its page.
        // eslint-disable-next-line no-await-in-loop
        const answer = await loadBranchFocus(createGit(long, "git"), branch, page);
        expect(answer.direct).toEqual(line.filter((entry) => page.includes(entry)));
        expect(answer.merged.toSorted()).toEqual(
          page.filter((entry) => ancestors.has(entry) && !lineSet.has(entry)).toSorted()
        );
      }
    }
    expect(list("main").length).toBeGreaterThan(WHOLE_HISTORY_LIMIT);
  });

  it("does not look for the common ancestor of hundreds of rows, each a walk of its own", async () => {
    const page = list("main").filter((_, index) => index % 30 === 3);
    const client = createGit(long, "git");
    const raw = vi.spyOn(client, "raw");
    const answer = await loadBranchFocus(client, "main", page);
    expect(answer.direct.length + answer.merged.length).toBe(page.length);
    expect(page.length).toBeGreaterThan(150);
    const named = raw.mock.calls.map(([args]) => (args as unknown as string[]).length);
    expect(Math.max(...named)).toBeLessThan(110);
  });

  it.each([300, 500])("does not walk to the start of it for its last %i rows", async (rows) => {
    const page = list("--date-order", "--branches", `--max-count=${rows}`);
    const client = createGit(long, "git");
    const answers: Array<Promise<string>> = [];
    const raw = client.raw.bind(client);
    client.raw = ((args: string[]) => {
      const answer = raw(args);
      answers.push(answer as unknown as Promise<string>);
      return answer;
    }) as typeof client.raw;
    const read = commands.readGitWithInput;
    const spy = vi.spyOn(commands, "readGitWithInput").mockImplementation((...args) => {
      const answer = read(...args);
      answers.push(answer);
      return answer;
    });
    try {
      const answer = await loadBranchFocus(client, "main", page);
      expect(answer.direct.length + answer.merged.length).toBeGreaterThan(200);
      const sizes = (await Promise.all(answers)).map((output) => output.split("\n").length - 1);
      expect(Math.max(...sizes)).toBe(WHOLE_HISTORY_LIMIT + 1);
      expect(sizes.filter((size) => size > MERGED)).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
  });
});
