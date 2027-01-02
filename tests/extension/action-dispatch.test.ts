import { beforeEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import type { RefAction, RepositoryAction } from "@/backend/types";

import { hostPage } from "@tests/extension/host-page";

const backend = vi.hoisted(() => ({
  addTag: vi.fn(),
  deleteTag: vi.fn(),
  pushTag: vi.fn(),
  createBranch: vi.fn(),
  deleteBranch: vi.fn(),
  renameBranch: vi.fn(),
  checkoutBranch: vi.fn(),
  checkoutCommit: vi.fn(),
  cherrypickCommit: vi.fn(),
  revertCommit: vi.fn(),
  resetToCommit: vi.fn(),
  mergeBranch: vi.fn(),
  mergeCommit: vi.fn(),
  fetchRemote: vi.fn(),
  manageRemote: vi.fn()
}));

vi.mock("@/backend/gitClient", () => ({
  createGit: (repo: string, gitPath: string) => ({ repo, gitPath })
}));
// The stand-in clients cannot run Git, so actions run without the Safety Net's records.
vi.mock("@/backend/actions/safetyNet", () => ({
  recordedAction: async (_git: unknown, _action: unknown, work: () => Promise<unknown>) => ({
    result: await work(),
    record: null
  })
}));
vi.mock("@/backend/actions/tag", () => backend);
vi.mock("@/backend/actions/branch", () => backend);
vi.mock("@/backend/actions/commit", () => backend);
vi.mock("@/backend/actions/merge", () => backend);
vi.mock("@/backend/actions/remote", () => backend);
vi.mock("@/backend/actions/remotes", () => backend);
vi.mock("@/backend/actions/repository", { spy: true });
vi.mock("@/extension/watchers/git-repo.watcher");

beforeEach(() => {
  for (const run of Object.values(backend)) {
    run.mockResolvedValue(undefined);
  }
});

const config = { gitPath: () => "/usr/bin/git" };

describe("action dispatch", () => {
  it.each<RefAction["kind"]>([
    "addTag",
    "deleteTag",
    "pushTag",
    "createBranch",
    "deleteBranch",
    "renameBranch",
    "checkoutBranch",
    "checkoutCommit",
    "cherrypickCommit",
    "revertCommit",
    "resetToCommit",
    "mergeBranch",
    "mergeCommit",
    "fetchRemote"
  ])("runs %s in the requested repository", async (kind) => {
    const page = hostPage({ config });
    const action = { kind, field: "value" } as unknown as RepositoryAction;

    expect(await page.act("/repo", action)).toBeNull();

    expect(backend[kind]).toHaveBeenCalledExactlyOnceWith(
      { repo: "/repo", gitPath: "/usr/bin/git" },
      action
    );
    const others = Object.entries(backend).filter(([name]) => name !== kind);
    expect(others.every(([, other]) => other.mock.calls.length === 0)).toBe(true);
  });

  it("runs a repository action with a client of the configured Git", async () => {
    const action: RepositoryAction = { kind: "removeRemote", name: "origin" };
    expect(await hostPage({ config }).act("/repo", action)).toBeNull();
    expect(runRepositoryAction).toHaveBeenCalledExactlyOnceWith(
      { repo: "/repo", gitPath: "/usr/bin/git" },
      action
    );
  });

  it("reports a backend failure as the reason the action failed", async () => {
    backend.deleteBranch.mockRejectedValueOnce(new Error("not fully merged"));
    const ending = await hostPage({ config }).request("git.action", {
      repo: "/repo",
      action: { kind: "deleteBranch", branchName: "topic", forceDelete: false }
    });
    expect(ending).toEqual({ result: null, error: { message: "not fully merged" } });
  });
});
