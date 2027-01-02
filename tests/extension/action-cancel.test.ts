import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";
import { hostPage } from "@tests/extension/host-page";

// Deleting the tag is recorded in the Safety Net, which offers its Undo in a notification.
vi.mock("vscode", () => ({
  l10n: { t: (message: string) => message },
  window: { showInformationMessage: vi.fn() }
}));
vi.mock("@/extension/watchers/git-repo.watcher");

let repo: string;
let marker: string;

beforeEach(() => {
  repo = makeRepo();
  marker = path.join(repo, ".git", "ssh-started");
  git(["remote", "add", "origin", "ssh://git@example.invalid/repository.git"], repo);
  git(
    ["config", "core.sshCommand", `touch "${marker.split(path.sep).join("/")}"; sleep 20; :`],
    repo
  );
  git(["tag", "v1"], repo);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }));

it("stops a stalled push on request and releases the repository", async () => {
  const page = hostPage();
  const dropTag = () => page.act(repo, { kind: "deleteTag", tagName: "v1" });

  const push = page.request(
    "git.action",
    { repo, action: { kind: "pushTag", tagName: "v1", remote: "origin" } },
    "push"
  );
  await vi.waitFor(() => expect(fs.existsSync(marker)).toBe(true), { timeout: 5000 });

  // Another request for a different action does not stop it.
  await page.cancel("other");
  expect(await dropTag()).toMatch(/Another Git/);
  expect(page.answerTo("push")).toBeUndefined();

  const stoppedAt = Date.now();
  await page.cancel("push");
  expect(await push).toEqual({
    result: null,
    error: { message: "The Git operation was cancelled.", code: "cancelled" }
  });
  expect(Date.now() - stoppedAt).toBeLessThan(5000);

  expect(await dropTag()).toBeNull();
  expect(gitOutput(["tag"], repo)).toBe("");
}, 20_000);
