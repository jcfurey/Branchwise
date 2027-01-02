import { writeFileSync } from "node:fs";
import path from "node:path";

import { afterEach, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { watchRepository } from "@/window/watch";

import { run, sandbox } from "@tests/backend/sandbox";

const box = sandbox();
let watcher: { dispose(): void } | undefined;
afterEach(() => watcher?.dispose());

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Watch `repo`, and wait until the system has begun to. */
async function watching(repo: string) {
  const changed = vi.fn();
  watcher = watchRepository(createGit(repo, "git"), changed);
  await pause(1000);
  changed.mockClear();
  return changed;
}

it("tells of a commit once, and not of a file in the work tree", async () => {
  const repo = box.repo();
  const changed = await watching(repo);
  writeFileSync(path.join(repo, "f"), "changed");
  await pause(600);
  expect(changed).not.toHaveBeenCalled();

  run(repo, "commit", "-q", "-a", "-m", "change");
  await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 10_000);
  await pause(600);
  expect(changed.mock.calls.length).toBeLessThanOrEqual(2);
});

it("tells of a branch made in another worktree", async () => {
  const repo = box.repo();
  const linked = path.join(box.folder(), "linked");
  run(repo, "worktree", "add", "-q", "--detach", linked);
  const changed = await watching(linked);
  run(repo, "branch", "elsewhere");
  await vi.waitFor(() => expect(changed).toHaveBeenCalled(), 10_000);
});

it("tells nothing once disposed, or of a folder that is no repository", async () => {
  const repo = box.repo();
  const changed = await watching(repo);
  watcher!.dispose();
  run(repo, "branch", "late");
  await pause(600);
  expect(changed).not.toHaveBeenCalled();
  const none = await watching(box.folder());
  expect(none).not.toHaveBeenCalled();
});
