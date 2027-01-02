// @vitest-environment jsdom
import { effect } from "@preact/signals";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { GitRepo } from "@/types";

import { answer, paramsOf, refuse, sent } from "@tests/webview/protocol";
import { vscodeApi } from "@tests/webview/setup";

let list: typeof import("@/webview/lib/stores/repo-list.store").repoListStore;

beforeEach(async () => {
  vi.resetModules();
  vscodeApi.postMessage.mockClear();
  // A fresh copy of the list, and of the client under it: each test starts without either's past.
  ({ repoListStore: list } = await import("@/webview/lib/stores/repo-list.store"));
});

const repo = (path: string, name = path.slice(1)): GitRepo => ({ name, path });

/** Answer the scan posted as number `at`, counted from the oldest. */
const found = (at: number, repos: Array<GitRepo>) => answer(sent("repo.scan")[at]!, { repos });

describe("load", () => {
  it("posts its scan before returning, and keeps the answer's own array", async () => {
    const pending = list.load();
    expect(paramsOf("repo.scan")).toEqual([null]);
    expect(list.get()).toBeUndefined();

    const repos = [repo("/b"), repo("/A"), repo("/a")];
    found(0, repos);
    await expect(pending).resolves.toBe(repos);
    expect(list.get()).toBe(repos);
    expect(list.get()!.map((entry) => entry.path)).toEqual(["/b", "/A", "/a"]);
  });

  it("rejects a failed scan and keeps the list it had", async () => {
    const first = list.load();
    found(0, [repo("/kept")]);
    const kept = await first;

    const second = list.load();
    refuse(sent("repo.scan")[1]!, "scan failed");
    await expect(second).rejects.toThrow(new Error("scan failed"));
    expect(list.get()).toBe(kept);
  });

  it("keeps the newest scan's answer when an older one arrives after it", async () => {
    const older = list.load();
    const newer = list.load();

    found(1, [repo("/second")]);
    await newer;
    found(0, [repo("/first")]);
    await older;

    expect(list.get()).toEqual([repo("/second")]);
  });

  it("still takes an older answer that arrives first, then the newer one", async () => {
    const older = list.load();
    const newer = list.load();

    found(0, [repo("/first")]);
    await older;
    expect(list.get()).toEqual([repo("/first")]);

    found(1, [repo("/second")]);
    await newer;
    expect(list.get()).toEqual([repo("/second")]);
  });
});

describe("add", () => {
  it("makes a one-entry list from nothing", () => {
    list.add(repo("/q"));
    expect(list.get()).toEqual([{ name: "q", path: "/q" }]);
  });

  it("sorts by path into a new array, leaving the scan's array alone", async () => {
    const scanned = [repo("/c"), repo("/a")];
    const pending = list.load();
    found(0, scanned);
    await pending;

    list.add(repo("/b"));
    expect(list.get()!.map((entry) => entry.path)).toEqual(["/a", "/b", "/c"]);
    expect(list.get()).not.toBe(scanned);
    expect(scanned.map((entry) => entry.path)).toEqual(["/c", "/a"]);
  });

  it("replaces the entry with the same path, and posts nothing", () => {
    list.add(repo("/c", "c"));
    const before = list.get();
    list.add(repo("/c", "renamed"));
    expect(list.get()).toEqual([{ name: "renamed", path: "/c" }]);
    expect(list.get()).not.toBe(before);
    expect(vscodeApi.postMessage).not.toHaveBeenCalled();
  });
});

it("wakes a reader after each change of the list", async () => {
  let runs = 0;
  const stop = effect(() => {
    list.get();
    runs += 1;
  });

  const pending = list.load();
  found(0, [repo("/x")]);
  await pending;
  expect(runs).toBe(2);

  list.add(repo("/y"));
  expect(runs).toBe(3);
  stop();
});
