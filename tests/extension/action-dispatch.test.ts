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
  gitClientFactory: (repo: string) => ({ getInstance: () => ({ repo }) })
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
  it.each<[RefAction["kind"], boolean]>([
    ["addTag", false],
    ["deleteTag", false],
    ["pushTag", false],
    ["createBranch", false],
    ["deleteBranch", false],
    ["renameBranch", false],
    ["checkoutBranch", false],
    ["checkoutCommit", false],
    ["cherrypickCommit", false],
    ["revertCommit", false],
    ["resetToCommit", false],
    ["mergeBranch", true],
    ["mergeCommit", true],
    ["fetchRemote", false]
  ])("runs %s in the requested repository", async (kind, binary) => {
    const page = hostPage({ config });
    const action = { kind, field: "value" } as unknown as RepositoryAction;

    expect(await page.act("/repo", action)).toBeNull();

    expect(backend[kind]).toHaveBeenCalledExactlyOnceWith(
      { repo: "/repo" },
      action,
      ...(binary ? ["/usr/bin/git"] : [])
    );
    const others = Object.entries(backend).filter(([name]) => name !== kind);
    expect(others.every(([, other]) => other.mock.calls.length === 0)).toBe(true);
  });

  it("runs a repository action with its action and Git path", async () => {
    const action: RepositoryAction = { kind: "removeRemote", name: "origin" };
    expect(await hostPage({ config }).act("/repo", action)).toBeNull();
    expect(runRepositoryAction).toHaveBeenCalledExactlyOnceWith(
      { repo: "/repo" },
      action,
      "/usr/bin/git"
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
