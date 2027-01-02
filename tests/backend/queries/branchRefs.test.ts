import * as fs from "node:fs";
import * as path from "node:path";

import { beforeEach, expect, it } from "vitest";

import { createGit } from "@/backend/gitClient";
import { type BranchReader, createBranchReader } from "@/backend/queries/branchRefs";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";

/** `main` with three commits, where `topic` is one ahead and two behind, and `done` is merged. */
const repo = freshRepo((dir) => {
  const commit = (message: string) => git(["commit", "-q", "--allow-empty", "-m", message], dir);
  git(["checkout", "-q", "-b", "topic"], dir);
  commit("topic");
  git(["checkout", "-q", "main"], dir);
  commit("second");
  git(["branch", "done"], dir);
  commit("third");
  git(["update-ref", "refs/remotes/origin/main", "main"], dir);
  git(["update-ref", "refs/remotes/origin/old", "main~1"], dir);
  git(["remote", "add", "origin", "https://example.com/origin.git"], dir);
  for (const branch of ["topic", "done"]) {
    git(["config", `branch.${branch}.remote`, "origin"], dir);
    git(["config", `branch.${branch}.merge`, "refs/heads/main"], dir);
  }
});

let read: BranchReader;
/** The Git commands run since they were last taken. */
let commands: string[][];
beforeEach(() => {
  read = createBranchReader();
  commands = [];
});

async function branches(reader = read) {
  const client = createGit(repo(), "git");
  const raw = client.raw.bind(client);
  client.raw = (args) => {
    commands.push(args);
    return raw(args);
  };
  return await reader(client);
}
/** Whether Git walked the history since this was last asked. */
const walked = () =>
  commands.splice(0).some((args) => args.join(" ").match(/upstream:track|--merged/) !== null);

it("reads how far branches are from their upstreams and which ones HEAD contains", async () => {
  const { refs, tracking, merged } = await branches();
  expect(refs.find((ref) => ref.ref === "refs/heads/topic")).toMatchObject({
    upstream: "refs/remotes/origin/main",
    current: false,
    hash: gitOutput(["rev-parse", "topic"], repo())
  });
  expect(tracking.get("refs/heads/topic")).toBe("[ahead 1, behind 2]");
  expect(tracking.get("refs/heads/done")).toBe("[behind 1]");
  expect([...merged].toSorted()).toEqual(["refs/heads/done", "refs/heads/main"]);
});

it("walks the history once while every ref stays in its place", async () => {
  const first = await branches();
  expect(walked()).toBe(true);
  fs.writeFileSync(path.join(repo(), "f"), "a changed file\n");
  expect(await branches()).toEqual(first);
  expect(walked()).toBe(false);
});

it.each<[string, () => void]>([
  ["a branch moves", () => git(["update-ref", "refs/heads/done", "topic"], repo())],
  ["an upstream moves", () => git(["update-ref", "refs/remotes/origin/main", "topic"], repo())],
  ["an upstream is deleted", () => git(["update-ref", "-d", "refs/remotes/origin/main"], repo())],
  [
    "a branch follows another one",
    () => git(["config", "branch.topic.merge", "refs/heads/old"], repo())
  ],
  [
    "another branch is checked out",
    () => git(["symbolic-ref", "HEAD", "refs/heads/topic"], repo())
  ],
  ["a commit gets other parents", () => git(["replace", "--graft", "topic", "main"], repo())],
  [
    "the history is cut off",
    () =>
      fs.writeFileSync(
        path.join(repo(), ".git", "shallow"),
        `${gitOutput(["rev-parse", "main~1"], repo())}\n`
      )
  ]
])("walks it again once %s", async (_what, change) => {
  const before = await branches();
  change();
  commands = [];
  const after = await branches();
  expect(walked()).toBe(true);
  expect(after).not.toEqual(before);
  // What a reader that remembers nothing finds.
  expect(after).toEqual(await branches(createBranchReader()));
});

it.each<[string, () => void]>([
  // The commit of a detached HEAD is not among the refs.
  ["HEAD is detached", () => git(["checkout", "-q", "--detach", "topic"], repo())],
  ["there is no commit yet", () => git(["symbolic-ref", "HEAD", "refs/heads/unborn"], repo())],
  [
    "an upstream is none of the listed refs",
    () => {
      git(["update-ref", "refs/elsewhere/main", "main"], repo());
      git(["config", "remote.origin.fetch", "+refs/heads/*:refs/elsewhere/*"], repo());
    }
  ]
])("remembers nothing while %s", async (_what, change) => {
  change();
  const first = await branches();
  expect(walked()).toBe(true);
  expect(await branches()).toEqual(first);
  expect(walked()).toBe(true);
});

it("does not remember what a ref that moved between its two reads makes uncertain", async () => {
  const client = createGit(repo(), "git");
  const raw = client.raw.bind(client);
  let moved = false;
  client.raw = async (args) => {
    if (args.includes("--merged=HEAD") && !moved) {
      moved = true;
      git(["update-ref", "refs/heads/done", "main"], repo());
    }
    return await raw(args);
  };
  // The listing may have been read before or after the move; the next read is right either way.
  await read(client);
  expect(moved).toBe(true);
  expect(await branches()).toEqual(await branches(createBranchReader()));
});
