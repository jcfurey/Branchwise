import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadHistory } from "@/backend/queries/history";
import type { HistoryFilter } from "@/backend/types";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

const ANY: HistoryFilter = {
  text: "",
  author: "",
  since: "",
  until: "",
  path: "",
  revision: "",
  follow: false
};

/** Each commit's subject, newest first. */
const subjects = (page: { entries: { message: string }[] }) =>
  page.entries.map((entry) => entry.message);

/**
 * Only read. After `init` on `main`:
 * - `fix one`, authored by Ann and committed by Cid, tagged `v1.0` (lightweight);
 * - `fix 2.0`, authored and committed by Bob, tagged `V2.0` (annotated), and the tip of `release`;
 * - `feature work`, by T, the tip of `main`;
 * - `remote only`, by T, the tip of `refs/remotes/origin/topic` and of the hidden
 *   `refs/remotes/mirror/topic`, and on no local branch.
 */
describe("searching history by committer, branch and tag names", () => {
  let repo = "";
  const ids: Record<string, string> = {};

  function commit(subject: string, author: string, committer: string) {
    fs.writeFileSync(path.join(repo, "f"), subject + "\n");
    git(["add", "f"], repo);
    git(
      [
        "-c",
        `user.name=${committer}`,
        "-c",
        `user.email=${committer.toLowerCase()}@example.com`,
        "commit",
        "-q",
        `--author=${author} <${author.toLowerCase()}@example.com>`,
        "-m",
        subject
      ],
      repo
    );
    ids[subject] = gitOutput(["rev-parse", "HEAD"], repo);
  }

  beforeAll(() => {
    repo = makeRepo();
    commit("fix one", "Ann", "Cid");
    git(["tag", "v1.0"], repo);
    commit("fix 2.0", "Bob", "Bob");
    git(["tag", "-a", "V2.0", "-m", "second"], repo);
    git(["branch", "release"], repo);
    commit("feature work", "T", "T");
    git(["checkout", "-q", "-b", "scratch"], repo);
    commit("remote only", "T", "T");
    git(["update-ref", "refs/remotes/origin/topic", "HEAD"], repo);
    git(["update-ref", "refs/remotes/mirror/topic", "HEAD"], repo);
    git(["checkout", "-q", "main"], repo);
    git(["branch", "-D", "scratch"], repo);
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("matches the committer, not the author", async () => {
    const client = createGit(repo, "git");
    expect(subjects(await loadHistory(client, { ...ANY, committer: "cid" }, 0))).toStrictEqual([
      "fix one"
    ]);
    expect(subjects(await loadHistory(client, { ...ANY, committer: "ann" }, 0))).toStrictEqual([]);
  });

  it("lists the commits that matching tags point to, annotated or not, ignoring case", async () => {
    const client = createGit(repo, "git");
    const page = await loadHistory(client, { ...ANY, tag: "v" }, 0);
    expect(subjects(page)).toStrictEqual(["fix 2.0", "fix one"]);
    expect(subjects(await loadHistory(client, { ...ANY, tag: "2.0" }, 0))).toStrictEqual([
      "fix 2.0"
    ]);
  });

  it("lists the commits that matching branches point to, local and visible remote", async () => {
    const client = createGit(repo, "git");
    expect(subjects(await loadHistory(client, { ...ANY, branch: "topic" }, 0))).toStrictEqual([
      "remote only"
    ]);
    expect(
      subjects(
        await loadHistory(client, { ...ANY, branch: "topic" }, 0, { hiddenRemotes: ["origin"] })
      )
    ).toStrictEqual(["remote only"]);
    expect(
      subjects(
        await loadHistory(client, { ...ANY, branch: "topic" }, 0, {
          hiddenRemotes: ["origin", "mirror"]
        })
      )
    ).toStrictEqual([]);
    expect(
      subjects(
        await loadHistory(client, { ...ANY, branch: "topic" }, 0, { showRemoteBranches: false })
      )
    ).toStrictEqual([]);
  });

  it("joins branch and tag matches, and narrows them with the other fields", async () => {
    const client = createGit(repo, "git");
    expect(
      subjects(await loadHistory(client, { ...ANY, branch: "main", tag: "v1" }, 0))
    ).toStrictEqual(["feature work", "fix one"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, tag: "v", author: "bob" }, 0))
    ).toStrictEqual(["fix 2.0"]);
    expect(subjects(await loadHistory(client, { ...ANY, tag: "v", text: "one" }, 0))).toStrictEqual(
      ["fix one"]
    );
  });

  it("finds nothing when no name matches", async () => {
    const client = createGit(repo, "git");
    expect(await loadHistory(client, { ...ANY, tag: "nope" }, 0)).toStrictEqual({
      entries: [],
      more: false
    });
  });

  it("reads the fields as literal text unless regular expressions are asked for", async () => {
    const client = createGit(repo, "git");
    expect(subjects(await loadHistory(client, { ...ANY, text: "fix [0-9]" }, 0))).toStrictEqual([]);
    expect(
      subjects(await loadHistory(client, { ...ANY, text: "fix [0-9]", regex: true }, 0))
    ).toStrictEqual(["fix 2.0"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, tag: "^v1", regex: true }, 0))
    ).toStrictEqual(["fix one"]);
  });

  it("rejects a branch or tag pattern that is not a regular expression", async () => {
    const client = createGit(repo, "git");
    await expect(loadHistory(client, { ...ANY, tag: "(", regex: true }, 0)).rejects.toThrow(
      "'(' is not a valid regular expression."
    );
  });

  it("offers the branch and tag names that contain the search text on its first page", async () => {
    const client = createGit(repo, "git");
    const page = await loadHistory(client, { ...ANY, text: "o" }, 0);
    expect(page.refs?.toSorted()).toStrictEqual([
      "refs/remotes/mirror/topic",
      "refs/remotes/origin/topic"
    ]);
    expect(
      (await loadHistory(client, { ...ANY, text: "o" }, 0, { hiddenRemotes: ["mirror"] })).refs
    ).toStrictEqual(["refs/remotes/origin/topic"]);
    expect((await loadHistory(client, { ...ANY, text: "V2" }, 0)).refs).toStrictEqual([
      "refs/tags/V2.0"
    ]);
    expect((await loadHistory(client, { ...ANY, text: "o" }, 100)).refs).toBeUndefined();
    expect((await loadHistory(client, ANY, 0)).refs).toBeUndefined();
    // A commit ID shows that commit alone.
    expect(
      (await loadHistory(client, { ...ANY, text: ids["fix one"]!.slice(0, 10) }, 0)).refs
    ).toBeUndefined();
  });
});

describe("a tag search over many tags", () => {
  /** Enough tagged commits that their IDs, 41 characters a line, exceed Windows' 32,767. */
  const COUNT = 1000;
  let repo = "";

  beforeAll(() => {
    repo = makeRepo();
    // One fast-import builds every commit and tag: a thousand Git processes would take minutes
    // on Windows. Each commit is a second newer than the last, so the order is certain.
    const parent = gitOutput(["rev-parse", "HEAD"], repo);
    const stream = Array.from({ length: COUNT }, (_, index) =>
      [
        "commit refs/heads/bulk",
        `mark :${index + 1}`,
        `committer T <t@t.com> ${1_700_000_000 + index} +0000`,
        `data ${String(index).length + 1}`,
        `c${index}`,
        index === 0 ? `from ${parent}` : `from :${index}`,
        `reset refs/tags/release-${"x".repeat(40)}-${index}`,
        `from :${index + 1}`,
        ""
      ].join("\n")
    ).join("\n");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: stream + "\n" });
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("pages through every matching tag's commit, newest first", async () => {
    const client = createGit(repo, "git");
    const offsets = Array.from({ length: COUNT / 100 }, (_, page) => page * 100);
    const pages = await Promise.all(
      offsets.map((offset) => loadHistory(client, { ...ANY, tag: "release-" }, offset))
    );
    expect(pages.map((page) => page.more)).toStrictEqual(
      offsets.map((offset) => offset + 100 < COUNT)
    );
    expect(pages.flatMap((page) => subjects(page))).toStrictEqual(
      Array.from({ length: COUNT }, (_, index) => `c${COUNT - 1 - index}`)
    );
  });
});

describe("a tag search in a bare repository", () => {
  let source = "";
  let bare = "";

  beforeAll(() => {
    source = makeRepo();
    git(["tag", "v1"], source);
    bare = source + "-bare.git";
    git(["clone", "-q", "--bare", source, bare], source);
  });

  afterAll(() => {
    for (const dir of [source, bare]) {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });

  it("runs Git in the repository, which has no work tree", async () => {
    const client = createGit(bare, "git");
    expect(subjects(await loadHistory(client, { ...ANY, tag: "v1" }, 0))).toStrictEqual(["init"]);
  });
});

/**
 * Only read. After `init`, each commit by T unless named:
 * - `add parser` adds `export function parseConfig() {}` to `src/a.ts`;
 * - `use parser`, by Bob, adds `parseConfig();` to `src/b.ts`;
 * - `tidy` adds a comment to `src/a.ts`;
 * - `rename parameter` changes the line in `src/a.ts` to `parseConfig(text)`, which keeps the
 *   number of `parseConfig` in the file;
 * - `remove parser` takes that line out of `src/a.ts`;
 * - `dash text` adds `notes.txt` holding `--output=x`.
 */
describe("searching the content of changes", () => {
  let repo = "";

  function commit(subject: string, files: Record<string, string>, author = "T") {
    for (const [file, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
      fs.writeFileSync(path.join(repo, file), contents);
      git(["add", "--", file], repo);
    }
    git(
      ["commit", "-q", `--author=${author} <${author.toLowerCase()}@example.com>`, "-m", subject],
      repo
    );
  }

  beforeAll(() => {
    repo = makeRepo();
    commit("add parser", { "src/a.ts": "export function parseConfig() {}\n" });
    commit("use parser", { "src/b.ts": "parseConfig();\n" }, "Bob");
    commit("tidy", { "src/a.ts": "export function parseConfig() {}\n// tidy\n" });
    commit("rename parameter", { "src/a.ts": "export function parseConfig(text) {}\n// tidy\n" });
    commit("remove parser", { "src/a.ts": "// tidy\n" });
    commit("dash text", { "notes.txt": "--output=x\n" });
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("finds the commits that add or remove the text, ignoring case", async () => {
    const client = createGit(repo, "git");
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig" }, 0))
    ).toStrictEqual(["remove parser", "use parser", "add parser"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "PARSECONFIG" }, 0))
    ).toStrictEqual(["remove parser", "use parser", "add parser"]);
  });

  it("reads the text literally unless regular expressions are asked for", async () => {
    const client = createGit(repo, "git");
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig(text" }, 0))
    ).toStrictEqual(["remove parser", "rename parameter"]);
    expect(subjects(await loadHistory(client, { ...ANY, changes: "parse.*\\(\\)" }, 0))).toEqual(
      []
    );
  });

  it("with regular expressions, finds the commits that add or remove matching lines", async () => {
    const client = createGit(repo, "git");
    // Unlike the literal search, the line changed by `rename parameter` matches.
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig", regex: true }, 0))
    ).toStrictEqual(["remove parser", "rename parameter", "use parser", "add parser"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "^// ti[a-z]+$", regex: true }, 0))
    ).toStrictEqual(["tidy"]);
  });

  it("narrows the results with the other fields", async () => {
    const client = createGit(repo, "git");
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig", path: "src/b.ts" }, 0))
    ).toStrictEqual(["use parser"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig", path: "src" }, 0))
    ).toStrictEqual(["remove parser", "use parser", "add parser"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig", author: "bob" }, 0))
    ).toStrictEqual(["use parser"]);
    expect(
      subjects(await loadHistory(client, { ...ANY, changes: "parseConfig", text: "add" }, 0))
    ).toStrictEqual(["add parser"]);
    const followed = await loadHistory(
      client,
      { ...ANY, changes: "parseConfig", path: "src/a.ts", follow: true },
      0
    );
    expect(subjects(followed)).toStrictEqual(["remove parser", "add parser"]);
    expect(followed.entries.map((entry) => entry.filePath)).toStrictEqual(["src/a.ts", "src/a.ts"]);
  });

  it("treats text that looks like an option as text", async () => {
    const client = createGit(repo, "git");
    for (const regex of [false, true]) {
      expect(
        // eslint-disable-next-line no-await-in-loop
        subjects(await loadHistory(client, { ...ANY, changes: "--output=x", regex }, 0))
      ).toStrictEqual(["dash text"]);
    }
    expect(fs.existsSync(path.join(repo, "x"))).toBe(false);
  });
});

describe("a search of changes over many commits", () => {
  /** Every third commit adds the text, so the matches fill more than a page. */
  const COUNT = 330;
  let repo = "";

  beforeAll(() => {
    repo = makeRepo();
    const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}`;
    const parent = gitOutput(["rev-parse", "HEAD"], repo);
    const stream = Array.from({ length: COUNT }, (_, index) =>
      [
        "commit refs/heads/main",
        `mark :${index + 1}`,
        `committer T <t@t.com> ${1_700_000_000 + index} +0000`,
        data(`c${index}`),
        index === 0 ? `from ${parent}` : `from :${index}`,
        "M 100644 inline count",
        data(`${index}\n`),
        ...(index % 3 === 0 ? [`M 100644 inline found-${index}`, data("needle\n")] : []),
        ""
      ].join("\n")
    ).join("\n");
    execFileSync("git", ["fast-import", "--quiet"], { cwd: repo, input: stream + "\n" });
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("pages through the matches, not through the commits Git walked", async () => {
    const client = createGit(repo, "git");
    const pages = await Promise.all(
      [0, 100].map((offset) => loadHistory(client, { ...ANY, changes: "needle" }, offset))
    );
    expect(pages.map((page) => [page.entries.length, page.more])).toStrictEqual([
      [100, true],
      [10, false]
    ]);
    expect(pages.flatMap((page) => subjects(page))).toStrictEqual(
      Array.from({ length: COUNT / 3 }, (_, index) => `c${COUNT - 3 - index * 3}`)
    );
  });
});

/**
 * Only read. After `init`, 600 commits, of which every second one changes a file: `old.txt` up to
 * the 550th, which renames it to `new.txt`, and that name from then on. The rename is on the
 * first page of the file's history, and most of its commits come after it.
 */
describe("the history of a file changed by many commits", () => {
  const COUNT = 600;
  const RENAMED = 550;
  let repo = "";
  let followed: string[] = [];

  beforeAll(() => {
    repo = makeRepo();
    const data = (text: string) => `data ${Buffer.byteLength(text)}\n${text}`;
    const parent = gitOutput(["rev-parse", "HEAD"], repo);
    const body = Array.from({ length: 40 }, (_, line) => `line ${line}\n`).join("");
    const stream = Array.from({ length: COUNT }, (_, index) => {
      const number = index + 1;
      const file = number % 2 === 1 ? "other" : number < RENAMED ? "old.txt" : "new.txt";
      return [
        "commit refs/heads/main",
        `mark :${number}`,
        `committer T <t@t.com> ${1_700_000_000 + number} +0000`,
        data(`c${number}`),
        index === 0 ? `from ${parent}` : `from :${index}`,
        ...(number === RENAMED ? ["R old.txt new.txt"] : []),
        `M 100644 inline ${file}`,
        data(`${file === "other" ? "" : body}${number}\n`),
        ""
      ].join("\n");
    }).join("\n");
    execFileSync("git", ["fast-import", "--quiet", "--force"], {
      cwd: repo,
      input: stream + "\n"
    });
    git(["reset", "-q", "--hard"], repo);
    followed = gitOutput(["log", "--follow", "--format=%s", "--", "new.txt"], repo).split("\n");
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  const pagesOf = (filter: Partial<HistoryFilter>) =>
    Promise.all(
      [0, 100, 200].map((offset) =>
        loadHistory(createGit(repo, "git"), { ...ANY, path: "new.txt", ...filter }, offset)
      )
    );

  it("goes on past a rename from page to page when it is followed", async () => {
    const pages = await pagesOf({ follow: true });
    expect(pages.map((page) => [page.entries.length, page.more])).toStrictEqual([
      [100, true],
      [100, true],
      [100, false]
    ]);
    expect(pages.flatMap((page) => subjects(page))).toStrictEqual(followed);
    expect(pages[2]!.entries.at(-1)).toMatchObject({ message: "c2", filePath: "old.txt" });
  });

  it("stops at the rename when it is not, whatever `log.follow` says", async () => {
    const current = followed.slice(0, (COUNT - RENAMED) / 2 + 1);
    expect(current.at(-1)).toBe(`c${RENAMED}`);
    git(["config", "log.follow", "true"], repo);
    try {
      const pages = await pagesOf({});
      expect(pages.map((page) => subjects(page))).toStrictEqual([current, [], []]);
      expect(pages[0]!.more).toBe(false);
      // Ticked, the setting changes nothing either.
      expect((await pagesOf({ follow: true })).flatMap((page) => subjects(page))).toStrictEqual(
        followed
      );
    } finally {
      git(["config", "--unset", "log.follow"], repo);
    }
  });
});

it("finds the first commit whatever `log.showRoot` says", async () => {
  const repo = makeRepo();
  try {
    git(["config", "log.showRoot", "false"], repo);
    const client = createGit(repo, "git");
    const found = await Promise.all(
      [
        { path: "f", follow: true },
        { changes: "x" },
        { changes: "x", regex: true },
        { path: "f" }
      ].map(async (filter) => subjects(await loadHistory(client, { ...ANY, ...filter }, 0)))
    );
    expect(found).toStrictEqual([["init"], ["init"], ["init"], ["init"]]);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/**
 * Only read. `init` adds `f`; `left` changes `dir/a` and `right` `dir/b`, each on a branch of its
 * own, and `merge` joins the two. Every one is tagged with its name, and so is `empty`, which
 * changes nothing.
 */
describe("a search for named commits that changed a path", () => {
  let repo = "";

  beforeAll(() => {
    repo = makeRepo();
    git(["tag", "t/init"], repo);
    for (const [name, file] of [
      ["left", "a"],
      ["right", "b"]
    ] as const) {
      git(["checkout", "-q", "-b", name, "t/init"], repo);
      fs.mkdirSync(path.join(repo, "dir"), { recursive: true });
      fs.writeFileSync(path.join(repo, "dir", file), name);
      git(["add", "dir"], repo);
      git(["commit", "-q", "-m", name], repo);
      git(["tag", `t/${name}`], repo);
    }
    git(["merge", "-q", "--no-ff", "-m", "merge", "left"], repo);
    git(["tag", "t/merge"], repo);
    git(["commit", "-q", "--allow-empty", "-m", "empty"], repo);
    git(["tag", "t/empty"], repo);
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it.each([
    ["f", ["init"]],
    ["dir/a", ["left"]],
    // The merge took each file from one parent, but the folder as it is there from neither.
    ["dir", ["left", "merge", "right"]],
    ["nowhere", []]
  ])("finds those that Git's history of %s has", async (file, expected) => {
    const client = createGit(repo, "git");
    const page = await loadHistory(client, { ...ANY, tag: "t/", path: file }, 0);
    expect(subjects(page).toSorted()).toStrictEqual(expected);
    expect(
      gitOutput(["log", "--no-follow", "--format=%s", "--", file], repo)
        .split("\n")
        .filter(Boolean)
        .toSorted()
    ).toStrictEqual(expected);
  });

  it("finds them by their IDs in the same way", async () => {
    const client = createGit(repo, "git");
    const named = async (tag: string, file: string) => {
      const text = gitOutput(["rev-parse", tag], repo);
      return subjects(await loadHistory(client, { ...ANY, text, path: file }, 0));
    };
    expect(await named("t/merge", "dir")).toStrictEqual(["merge"]);
    expect(await named("t/merge", "dir/a")).toStrictEqual([]);
    expect(await named("t/empty", "dir")).toStrictEqual([]);
    expect(await named("t/init", "f")).toStrictEqual(["init"]);
  });
});
