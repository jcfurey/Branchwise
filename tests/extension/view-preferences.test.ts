import { expect, it, vi } from "vitest";
import type { ExtensionContext } from "vscode";

import { createRepoManager } from "@/backend/repoManager";
import { ExtensionState } from "@/extension/extension-state";
import type { GitRepoState, GraphPreferences } from "@/types";

import { freshRepo } from "@tests/backend/helpers";
import { hostPage } from "@tests/extension/host-page";

const repo = freshRepo();

it("merges preference patches in workspace storage and restores them after extension recreation", async () => {
  const disk = new Map<string, unknown>();
  const workspaceState = {
    get: (key: string, fallback: unknown) => structuredClone(disk.get(key) ?? fallback),
    update: vi.fn(async (key: string, value: unknown) => {
      disk.set(key, JSON.parse(JSON.stringify(value)));
    })
  };
  const globalState = { get: vi.fn(), update: vi.fn() };
  const context = {
    workspaceState,
    globalState,
    globalStoragePath: repo() + "/storage"
  } as unknown as ExtensionContext;
  function activate() {
    const manager = createRepoManager(new ExtensionState(context));
    const page = hostPage({ repoManager: manager });
    const save = (state: Partial<GitRepoState>) =>
      page.request("repo.save", { repo: repo(), state });
    return { manager, page, save };
  }
  const graphPreferences: GraphPreferences = {
    branchDisplay: "focus",
    focusBranch: "topic",
    focusPaused: true,
    focusDimming: "strong",
    showRemoteBranches: false
  };

  let extension = activate();
  await extension.save({ hiddenRemotes: ["origin"] });
  await extension.save({ graphPreferences });
  await extension.save({ columnWidths: [80, 90, 100, 110] });
  await extension.save({ hiddenColumns: ["author"] });
  extension.page.close();

  extension = activate();
  expect(await extension.page.request("repo.open", { repo: repo() })).toEqual({
    result: {
      columnWidths: [80, 90, 100, 110],
      hiddenRemotes: ["origin"],
      graphPreferences,
      hiddenColumns: ["author"]
    },
    error: null
  });
  expect(globalState.update).not.toHaveBeenCalled();
  // Reconciliation and later width updates retain the other persisted fields.
  extension.manager.updateHiddenRemotes(repo(), []);
  await extension.save({ columnWidths: [70, 80, 90, 100] });
  expect(extension.manager.get(repo())).toEqual({
    columnWidths: [70, 80, 90, 100],
    hiddenRemotes: [],
    graphPreferences,
    hiddenColumns: ["author"]
  });
  extension.page.close();
});
