import { execFileSync } from "node:child_process";
import * as fs from "node:fs";

import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadRefTargets } from "@/backend/queries/refTargets";
import * as runGit from "@/backend/utils/runGit";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

vi.mock(import("@/backend/utils/runGit"), { spy: true });

let repo: string;
let first: string;
let second: string;

/** Runs Git as if at `date`, so the order by date does not depend on the clock. */
function gitAt(date: string, args: string[]) {
  execFileSync("git", args, {
    cwd: repo,
    stdio: "pipe",
    env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date }
  });
}

beforeAll(() => {
  repo = makeRepo();
  first = gitOutput(["rev-parse", "HEAD"], repo);
  gitAt("2030-01-01T00:00:00Z", ["branch", "feature/older"]);
  gitAt("2030-01-01T00:00:00Z", ["tag", "light"]);
  fs.writeFileSync(`${repo}/f`, "second");
  gitAt("2030-01-02T00:00:00Z", ["commit", "-q", "-am", "Second change\n\nWith a body."]);
  second = gitOutput(["rev-parse", "HEAD"], repo);
  gitAt("2030-01-03T00:00:00Z", ["tag", "-a", "release/1.0", "-m", "Release notes"]);
  gitAt("2030-01-03T00:00:00Z", ["update-ref", "refs/remotes/mirror/main", second]);
  gitAt("2030-01-03T00:00:00Z", [
    "symbolic-ref",
    "refs/remotes/mirror/HEAD",
    "refs/remotes/mirror/main"
  ]);
  gitAt("2030-01-03T00:00:00Z", ["tag", "tree-tag", gitOutput(["rev-parse", "HEAD^{tree}"], repo)]);
});

afterAll(() => {
  fs.rmSync(repo, { recursive: true, force: true });
});

it("lists branches, remote branches and tags, newest first, with their commits' subjects", async () => {
  const targets = await loadRefTargets(createGit(repo, "git"));
  expect(targets).toEqual([
    { type: "head", name: "main", hash: second, subject: "Second change" },
    { type: "head", name: "feature/older", hash: first, subject: "init" },
    // The symbolic mirror/HEAD is not a branch of its own.
    { type: "remote", name: "mirror/main", hash: second, subject: "Second change" },
    // An annotated tag leads to its commit; a tag of a tree, which has no row, is left out.
    { type: "tag", name: "release/1.0", hash: second, subject: "Second change" },
    { type: "tag", name: "light", hash: first, subject: "init" }
  ]);
});

it("shows subjects stored in another encoding as the graph shows them", async () => {
  const own = makeRepo();
  try {
    /** A branch at a commit whose `encoding` header names `encoding`, with `subject` as its bytes. */
    const branch = (name: string, encoding: string, subject: Buffer) => {
      const tree = gitOutput(["rev-parse", "HEAD^{tree}"], own);
      const object = Buffer.concat([
        Buffer.from(
          `tree ${tree}\nauthor T <t@t.com> 1 +0000\ncommitter T <t@t.com> 1 +0000\n` +
            `encoding ${encoding}\n\n`
        ),
        subject,
        Buffer.from("\n")
      ]);
      const hash = execFileSync("git", ["hash-object", "-t", "commit", "-w", "--stdin"], {
        cwd: own,
        input: object,
        stdio: "pipe"
      })
        .toString()
        .trim();
      git(["update-ref", `refs/heads/${name}`, hash], own);
      return hash;
    };
    const latin = branch("latin", "ISO-8859-1", Buffer.from("caf\xe9 subject", "latin1"));
    git(["tag", "-a", "latin-tag", "-m", "note", latin], own);
    // ISO-2022-JP writes 日本 with escape sequences and ASCII letters alone.
    branch("japanese", "ISO-2022-JP", Buffer.from("\x1b$BF|K\\\x1b(B", "latin1"));

    const client = createGit(own, "git");
    const targets = new Map(
      (await loadRefTargets(client)).map((target) => [target.name, target.subject])
    );
    expect(Object.fromEntries(targets)).toEqual({
      main: "init",
      latin: "café subject",
      "latin-tag": "café subject",
      japanese: "日本"
    });
  } finally {
    fs.rmSync(own, { recursive: true, force: true });
  }
});

it("reads the subjects again only where one may be in another encoding", async () => {
  const read = vi.mocked(runGit.readGitWithInput).mockClear();
  const client = createGit(repo, "git");
  const raw = vi.spyOn(client, "raw");
  await loadRefTargets(client);
  expect(raw).toHaveBeenCalledTimes(1);
  expect(read).not.toHaveBeenCalled();
});
