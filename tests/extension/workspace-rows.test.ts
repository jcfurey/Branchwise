import { expect, it, vi } from "vitest";

import { repositoryQuery } from "@/backend/queries/repository";

import { hostPage } from "@tests/extension/host-page";

const listRepos = vi.hoisted(() => vi.fn(async () => ["/ws/a", "/ws/b"]));

vi.mock("@/backend/gitClient", () => ({
  gitClientFactory: (repo: string) => ({ getInstance: () => ({ repo }) })
}));
vi.mock("@/backend/queries/repository", () => ({
  repositoryQuery: vi.fn(async () => ({ kind: "workspace", entries: [] }))
}));
vi.mock("@/extension/workspace-scan", () => ({ listRepos, invalidateWorkspaceScan: vi.fn() }));

it("lists the picker's repositories, not every repository with saved state", async () => {
  const pruneMissing = vi.fn(async () => ["/deleted"]);
  const page = hostPage({
    config: { maxDepthOfRepoSearch: () => 2, nestedRepoSearchDepth: () => 1 },
    repoManager: {
      // Viewed once through File History in an earlier session.
      getRepos: () => ({ "/elsewhere/old": { columnWidths: null } }),
      pruneMissing
    }
  });

  const list = (repo: string) => page.request("git.query", { repo, query: { kind: "workspace" } });
  await list("/ws/b");
  await list("/ws/opened");
  expect(listRepos).toHaveBeenCalledWith("git", 2, 1);
  expect(pruneMissing).toHaveBeenCalledTimes(2);
  const listings = vi.mocked(repositoryQuery).mock.calls.map((call) => call[2]);
  expect(listings.map((listing) => listing?.repos)).toEqual([
    ["/ws/a", "/ws/b"],
    ["/ws/opened", "/ws/a", "/ws/b"]
  ]);
  // Every listing reads around the repository that asks, and shares what the others read.
  const [first, second] = listings;
  expect([first?.selected, second?.selected]).toEqual(["/ws/b", "/ws/opened"]);
  expect(first?.status).toBeDefined();
  expect(second?.status).toBe(first?.status);
});
