import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync, rmSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { it, expect, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadCommitStats } from "@/backend/queries/commitStats";
import { loadConflictForecast } from "@/backend/queries/conflictForecast";
import * as commands from "@/backend/utils/runGit";

import { git, gitOutput, freshRepo } from "@tests/backend/helpers";

const repository = freshRepo();

it("tries a shared tip just once and reuses the result while merge inputs are unchanged", async () => {
  const folder = repository();
  git(["checkout", "-qb", "one"], folder);
  writeFileSync(path.join(folder, "f"), "theirs");
  git(["commit", "-qam", "one"], folder);
  git(["branch", "two"], folder);
  git(["branch", "three"], folder);
  git(["checkout", "-q", "main"], folder);
  writeFileSync(path.join(folder, "f"), "ours");
  git(["commit", "-qam", "main"], folder);
  const client = createGit(folder, "git");
  const merges = vi.spyOn(commands, "readGitCode");
  const paths = vi.spyOn(commands, "readGitRecords");
  try {
    const first = await loadConflictForecast(client);
    expect(first.map((entry) => entry.branch).toSorted()).toEqual(["one", "three", "two"]);
    expect(await loadConflictForecast(client)).toEqual(first);
    expect(merges.mock.calls.filter(([, args]) => args[0] === "merge-tree")).toHaveLength(1);
    expect(paths.mock.calls.filter(([, args]) => args[0] === "diff-tree")).toHaveLength(1);
  } finally {
    merges.mockRestore();
    paths.mockRestore();
  }
});

it("updates both the conflict forecast and counts when a fetch reveals parents", async () => {
  const parent = repository();
  const shallow = parent + "-shallow";
  git(["checkout", "-qb", "topic"], parent);
  writeFileSync(path.join(parent, "f"), "theirs");
  git(["commit", "-qam", "topic"], parent);
  git(["checkout", "-q", "main"], parent);
  writeFileSync(path.join(parent, "f"), "ours");
  git(["commit", "-qam", "main"], parent);
  git(
    ["clone", "--quiet", "--depth=1", "--no-single-branch", pathToFileURL(parent).href, shallow],
    parent
  );
  try {
    git(["branch", "topic", "origin/topic"], shallow);
    const gitClient = createGit(shallow, "git");
    const hash = gitOutput(["rev-parse", "HEAD"], shallow);
    expect(gitOutput(["rev-parse", "--is-shallow-repository"], shallow)).toBe("true");
    expect(await loadConflictForecast(gitClient)).toHaveLength(0);
    expect((await loadCommitStats(gitClient, [hash]))[hash]?.deletions).toBe(0);
    // A second clone has the same two tips, but already knows their common parent.
    const full = createGit(parent, "git");
    expect.soft((await loadConflictForecast(full)).map((entry) => entry.files)).toEqual([["f"]]);
    git(["fetch", "--unshallow"], shallow);
    expect(gitOutput(["rev-parse", "--is-shallow-repository"], shallow)).toBe("false");
    const after = createGit(shallow, "git");
    expect.soft((await loadCommitStats(after, [hash]))[hash]?.deletions).toBe(1);
    expect.soft((await loadConflictForecast(after)).map((entry) => entry.files)).toEqual([["f"]]);

    expect.soft((await loadCommitStats(full, [hash]))[hash]?.deletions).toBe(1);

    const merge = spawnSync(
      "git",
      ["merge-tree", "--write-tree", "--name-only", "--no-messages", "main", "topic"],
      { cwd: shallow, encoding: "utf8" }
    );
    expect(merge.status).toBe(1);
    expect(merge.stdout.split("\n")).toContain("f");
  } finally {
    rmSync(shallow, { recursive: true, force: true });
  }
});

it.each([
  ".git/info/attributes",
  ".gitattributes",
  "src/.gitattributes",
  "src/nested/.gitattributes"
])("updates forecasts when %s changes without moving a branch", async (attributes) => {
  const folder = repository();
  const file = "src/nested/f";
  mkdirSync(path.join(folder, "src", "nested"), { recursive: true });
  writeFileSync(path.join(folder, file), "before\n");
  git(["add", file], folder);
  git(["commit", "-qm", "base"], folder);
  git(["checkout", "-qb", "topic"], folder);
  writeFileSync(path.join(folder, file), "theirs\n");
  git(["commit", "-qam", "attr topic"], folder);
  git(["checkout", "-q", "main"], folder);
  writeFileSync(path.join(folder, file), "ours\n");
  git(["commit", "-qam", "attr main"], folder);
  const client = createGit(folder, "git");
  const conflicts = async () => (await loadConflictForecast(client)).map((entry) => entry.files);
  expect(await conflicts()).toEqual([[file]]);
  writeFileSync(path.join(folder, attributes), "f merge=union\n");
  git(["merge-tree", "--write-tree", "main", "topic"], folder);
  expect(await conflicts()).toHaveLength(0);
  rmSync(path.join(folder, attributes));
  expect(await conflicts()).toEqual([[file]]);
});
