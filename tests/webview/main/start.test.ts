// @vitest-environment jsdom
import { effect } from "@preact/signals";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

import { now } from "@/webview/lib/clock";
import { maxCommits, selectedRepo } from "@/webview/lib/stores";
import { repoListStore } from "@/webview/lib/stores/repo-list.store";

import { methods, notify } from "@tests/webview/protocol";

import {
  PAGE_STRINGS,
  app,
  deferred,
  fakeExtension,
  initialized,
  prepareShell,
  repo,
  scanned
} from "./page-harness";

let scans = 0;
const initialize = deferred();

beforeAll(async () => {
  prepareShell();
  fakeExtension((method) => {
    if (method === "webview.initialize") {
      return initialize.answer;
    }
    if (method === "repo.scan") {
      scans += 1;
      return scanned(repo("/r/b"), repo("/r/a"));
    }
    return undefined;
  });
  await import("@/webview/main");
});

afterAll(() => vi.unstubAllGlobals());

it("shows a spinner at once, then the graph page for the first repository scanned", async () => {
  // Rendered while the script ran, before any answer.
  expect(app().querySelector("[role=status]")).not.toBeNull();
  expect(app().querySelector("[data-branchwise]")).toBeNull();
  expect(methods()).toEqual(["webview.initialize"]);

  initialize.release(initialized());
  await vi.waitFor(() => expect(methods()).toContain("page.ready"));
  expect(window.l10n).toBe(PAGE_STRINGS);
  expect(maxCommits.value).toBe(123);
  await vi.waitFor(() => expect(app().querySelector("[data-branchwise]")).not.toBeNull());
  await vi.waitFor(() => expect(selectedRepo.value).toBe("/r/b"));

  const messages = methods();
  expect(messages.filter((message) => message === "page.ready")).toHaveLength(1);
  expect(messages.indexOf("repo.scan")).toBeGreaterThan(messages.indexOf("webview.initialize"));
  expect(messages.indexOf("page.ready")).toBeGreaterThan(messages.indexOf("repo.scan"));
  expect(messages).toEqual(expect.arrayContaining(["repo.open", "git.branches"]));
});

it("selects a repository the extension offers, and falls back to the first after a rescan", async () => {
  notify("repo.select", repo("/r/c"));
  await vi.waitFor(() => expect(selectedRepo.value).toBe("/r/c"));
  expect(repoListStore.get()?.map((entry) => entry.path)).toContain("/r/c");

  notify("repo.rescan", null);
  await vi.waitFor(() => expect(scans).toBe(2));
  await vi.waitFor(() => expect(selectedRepo.value).toBe("/r/b"));
  expect(app().querySelector("[data-branchwise]")).not.toBeNull();
  // The page says it is ready once only.
  expect(methods().filter((message) => message === "page.ready")).toHaveLength(1);
});

it("keeps the clock turning, so that ages stay current", () => {
  const shown = vi.fn(() => now());
  const stop = effect(() => void shown());
  shown.mockClear();
  document.dispatchEvent(new Event("visibilitychange"));
  expect(shown).toHaveBeenCalledTimes(1);
  stop();
});
