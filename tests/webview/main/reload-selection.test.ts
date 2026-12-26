// @vitest-environment jsdom
import { afterAll, beforeEach, expect, it, vi } from "vitest";

import type { GitRepo } from "@/types";

import { vscodeApi } from "@tests/webview/setup";

import { fakeExtension, initialized, notify, prepareShell, repo, scanned } from "./page-harness";

/** What the page saved with VS Code, which hands it to the page when it loads again. */
let saved: unknown;

beforeEach(() => {
  saved = undefined;
  vscodeApi.setState.mockImplementation((state: unknown) => (saved = structuredClone(state)));
  vscodeApi.getState.mockImplementation(() => saved);
});
afterAll(() => vi.unstubAllGlobals());

/** Load the page as VS Code does: every module anew, with only the saved state left. */
async function load(...repos: GitRepo[]) {
  vi.resetModules();
  prepareShell();
  fakeExtension((method) => (method === "webview.initialize" ? initialized() : scanned(...repos)));
  await import("@/webview/main");
  const { selectedRepo } = await import("@/webview/lib/stores");
  await vi.waitFor(() => expect(selectedRepo.value).toBeDefined());
  return selectedRepo;
}

// VS Code loads the page again when its tab moves to another window, and on Reload Webviews.
it("shows the repository shown before the page was loaded again", async () => {
  const before = await load(repo("/r/a"), repo("/r/b"));
  expect(before.value).toBe("/r/a");
  notify("repo.select", repo("/r/b"));
  expect(before.value).toBe("/r/b");

  expect((await load(repo("/r/a"), repo("/r/b"))).value).toBe("/r/b");
});

it("shows the first repository when the one shown before is gone", async () => {
  await load(repo("/r/a"), repo("/r/b"));
  notify("repo.select", repo("/r/b"));

  expect((await load(repo("/r/a"), repo("/r/c"))).value).toBe("/r/a");
});
