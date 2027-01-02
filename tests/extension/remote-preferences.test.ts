import { rmSync } from "node:fs";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import * as repositoryActions from "@/backend/actions/repository";
import { gitClientFactory } from "@/backend/gitClient";
import * as repositoryQueries from "@/backend/queries/repository";
import { createRepoManager } from "@/backend/repoManager";
import type { RepositoryQueryData } from "@/backend/types";
import type { GitRepoSet } from "@/types";

import { git, makeRepo } from "@tests/backend/helpers";
import { hostPage } from "@tests/extension/host-page";

let repo: string;
beforeEach(() => {
  repo = makeRepo();
  for (const name of ["origin", "origin2", "team/upstream"]) {
    git(["remote", "add", name, "."], repo);
  }
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(repo, { recursive: true, force: true });
});

/** A page, and the records of its host, which start with these remotes hidden. */
function setup(hiddenRemotes: string[]) {
  const saved = {
    repos: { [repo]: { columnWidths: [100, 300, 80, 80, 80], hiddenRemotes } } as GitRepoSet
  };
  const saveRepos = vi.fn((repos: GitRepoSet) => {
    saved.repos = repos;
  });
  const manager = createRepoManager({ getRepos: () => saved.repos, saveRepos });
  const page = hostPage({ repoManager: manager });
  return {
    saved,
    manager,
    saveRepos,
    page,
    hidden: () => saved.repos[repo]?.hiddenRemotes,
    state: (id?: string) => page.request("git.query", { repo, query: { kind: "state" } }, id)
  };
}

it("persists an exact remote rename, including slashes, and sends preferences before success", async () => {
  const { page, saved } = setup(["origin", "origin2", "team/upstream"]);
  const rename = { kind: "renameRemote", name: "team/upstream", newName: "team/mirror" } as const;
  expect(await page.act(repo, rename)).toBeNull();
  expect(saved.repos[repo]).toEqual({
    columnWidths: [100, 300, 80, 80, 80],
    hiddenRemotes: ["origin", "origin2", "team/mirror"]
  });
  expect(page.notified("repo.state")).toEqual([{ repo, state: saved.repos[repo] }]);
  expect(page.received.map(({ kind }) => kind)).toEqual(["rpc.notify", "rpc.response"]);
});

it("cleans removed preferences, leaves visible renames visible, and restores saved state on selection", async () => {
  const { page, saved, hidden } = setup(["origin", "team/upstream"]);
  expect(await page.act(repo, { kind: "removeRemote", name: "origin" })).toBeNull();
  expect(hidden()).toEqual(["team/upstream"]);
  await page.act(repo, { kind: "renameRemote", name: "origin2", newName: "mirror" });
  await page.act(repo, { kind: "addRemote", name: "origin", url: ".", fetch: false });
  expect(hidden()).toEqual(["team/upstream"]);
  expect(page.notified("repo.state")).toHaveLength(1);
  expect(await page.request("repo.open", { repo })).toEqual({
    result: saved.repos[repo],
    error: null
  });
});

it("does not change preferences when Git rejects a rename or removal", async () => {
  const { page, hidden, saveRepos } = setup(["origin"]);
  const rename = { kind: "renameRemote", name: "origin", newName: "origin2" } as const;
  expect(await page.act(repo, rename)).toEqual(expect.any(String));
  expect(await page.act(repo, { kind: "removeRemote", name: "missing" })).toEqual(
    expect.any(String)
  );
  expect(hidden()).toEqual(["origin"]);
  expect(saveRepos).not.toHaveBeenCalled();
  expect(page.received).toHaveLength(2);
});

it("reconciles external changes while keeping orphan ref groups and configured empty remotes hidden", async () => {
  const { page, state, saved, hidden, saveRepos } = setup(["origin", "orphan", "team/upstream"]);
  git(["update-ref", "refs/remotes/orphan/topic", "HEAD"], repo);
  git(["remote", "rename", "origin", "external"], repo);
  expect(await state()).toMatchObject({ result: { kind: "state" }, error: null });
  expect(hidden()).toEqual(["orphan", "team/upstream"]);
  expect(page.notified("repo.state")).toEqual([{ repo, state: saved.repos[repo] }]);
  expect(page.received.map(({ kind }) => kind)).toEqual(["rpc.notify", "rpc.response"]);
  saveRepos.mockClear();
  await state();
  expect(saveRepos).not.toHaveBeenCalled();
});

it("keeps preferences when a repository state refresh fails", async () => {
  const { page, state, hidden, saveRepos } = setup(["origin"]);
  rmSync(repo, { recursive: true, force: true });
  expect(await state()).toEqual({ result: null, error: { message: expect.any(String) } });
  expect(hidden()).toEqual(["origin"]);
  expect(saveRepos).not.toHaveBeenCalled();
  expect(page.received).toHaveLength(1);
});

it("does not prune preferences changed while an older state query was running", async () => {
  const { state, saved, manager, hidden } = setup(["missing"]);
  const snapshot = await repositoryQueries.loadRepositoryState(
    gitClientFactory(repo, "git").getInstance()
  );
  const pending = Promise.withResolvers<RepositoryQueryData>();
  vi.spyOn(repositoryQueries, "repositoryQuery").mockReturnValueOnce(pending.promise);
  const loading = state();
  const updated = { columnWidths: [90, 80, 80, 80], hiddenRemotes: ["missing", "origin"] };
  manager.setRepoState(repo, updated);
  pending.resolve({ kind: "state", state: snapshot });
  await loading;
  expect(saved.repos[repo]).toBe(updated);
  await state();
  expect(hidden()).toEqual(["origin"]);
});

it("does not prune preferences for a state query that was cancelled", async () => {
  const { page, state, hidden } = setup(["missing"]);
  const snapshot = await repositoryQueries.loadRepositoryState(
    gitClientFactory(repo, "git").getInstance()
  );
  const pending = Promise.withResolvers<RepositoryQueryData>();
  vi.spyOn(repositoryQueries, "repositoryQuery").mockReturnValueOnce(pending.promise);
  const loading = state("cancelled");
  await page.cancel("cancelled");
  pending.resolve({ kind: "state", state: snapshot });
  await loading;
  expect(hidden()).toEqual(["missing"]);
});

it("does not prune preferences while an action of the same repository runs", async () => {
  const { page, state, hidden } = setup(["missing"]);
  const fetched = Promise.withResolvers<void>();
  vi.spyOn(repositoryActions, "runRepositoryAction").mockReturnValueOnce(fetched.promise);
  const fetching = page.act(repo + "/", { kind: "fetchRemote", remote: null, prune: false });
  await state();
  expect(hidden()).toEqual(["missing"]);
  fetched.resolve();
  expect(await fetching).toBeNull();
  await state();
  expect(hidden()).toEqual([]);
});
