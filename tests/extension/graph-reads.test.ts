import { beforeEach, describe, expect, it, vi } from "vitest";

import { gitClientFactory } from "@/backend/gitClient";
import { commitDetails } from "@/backend/queries/commitDetails";
import { historyQuery } from "@/backend/queries/history";
import { loadBranches } from "@/backend/queries/loadBranches";
import { loadCommits } from "@/backend/queries/loadCommits";
import { loadRemotes } from "@/backend/queries/loadRemotes";
import { repositoryQuery } from "@/backend/queries/repository";
import type { BranchList, CommitDetailsResult, CommitPage } from "@/backend/types";
import { logger } from "@/extension/util/logger";
import { muteGitRepoWatcher, selectWatchedRepo } from "@/extension/watchers/git-repo.watcher";
import { repositoryReadsRunning } from "@/extension/watchers/repository-reads";
import type { GitRepoState } from "@/types";

import { hostPage } from "@tests/extension/host-page";

vi.mock("@/backend/gitClient", () => ({ gitClientFactory: vi.fn() }));
vi.mock("@/backend/queries/loadCommits", () => ({ loadCommits: vi.fn() }));
vi.mock("@/backend/queries/loadBranches", () => ({ loadBranches: vi.fn() }));
vi.mock("@/backend/queries/commitDetails", () => ({ commitDetails: vi.fn() }));
vi.mock("@/backend/queries/loadRemotes", () => ({ loadRemotes: vi.fn() }));
vi.mock("@/backend/queries/repository", { spy: true });
vi.mock("@/backend/queries/history", { spy: true });
vi.mock("@/extension/watchers/git-repo.watcher");
vi.mock("@/extension/util/logger");

const HASH = "0123456789abcdef0123456789abcdef01234567";
const noCommits: CommitPage = {
  commits: [],
  head: null,
  moreCommitsAvailable: false,
  uncommittedChanges: 0
};
const main: BranchList = { branches: ["main"], head: "main" };
const noDetails: CommitDetailsResult = { commitDetails: null };

const config = {
  gitPath: () => "/opt/git",
  dateType: () => "Commit Date" as const,
  showSignatures: () => false,
  showUncommittedChanges: () => false
};

const commitsOf = (repo: string) => ({
  repo,
  branchName: "main",
  maxCommits: 50,
  showRemoteBranches: true
});
const branchesOf = (repo: string) => ({ repo, showRemoteBranches: false });
const detailsOf = (repo: string) => ({ repo, commitHash: HASH });

/** The reads that take a page's place in the graph, and the backend function behind each. */
const graphReads = [
  ["git.branches", branchesOf("/r"), loadBranches],
  ["git.commits", commitsOf("/r"), loadCommits],
  ["git.commitDetails", detailsOf("/r"), commitDetails]
] as const;

/** The signal the call-th read of `query` got through its client. */
function signalOf(
  query: typeof loadCommits | typeof loadBranches | typeof commitDetails | typeof repositoryQuery,
  call = 0
) {
  const client = vi.mocked(query).mock.calls[call]?.[0] as unknown as { signal: AbortSignal };
  return client.signal;
}

const watched = () => vi.mocked(selectWatchedRepo).mock.calls.map(([repo]) => repo);

beforeEach(() => {
  vi.mocked(gitClientFactory).mockImplementation(
    (repo, _gitPath, signal) => ({ getInstance: () => ({ repo, signal }) }) as never
  );
  vi.mocked(loadCommits).mockResolvedValue(noCommits);
  vi.mocked(loadBranches).mockResolvedValue(main);
  vi.mocked(commitDetails).mockResolvedValue(noDetails);
});

describe("what a refresh would read again", () => {
  it.each([
    ["git.branches", branchesOf("/r"), loadBranches],
    ["git.commits", commitsOf("/r"), loadCommits],
    ["git.query", { repo: "/r", query: { kind: "state" } }, repositoryQuery]
  ] as const)(
    "counts as running until %s has answered, so that the watcher can wait for it",
    async (method, params, query) => {
      const work = Promise.withResolvers<never>();
      vi.mocked(query).mockReturnValueOnce(work.promise);
      const page = hostPage({ config });
      expect(repositoryReadsRunning()).toBe(false);

      const reading = page.request(method, params);
      await Promise.resolve();
      expect(repositoryReadsRunning()).toBe(true);
      // A commit's details are not read again by a refresh, and hold nothing back.
      await page.request("git.commitDetails", detailsOf("/r"));
      expect(repositoryReadsRunning()).toBe(true);

      work.resolve({ kind: "stashes", stashes: [] } as never);
      await reading;
      expect(repositoryReadsRunning()).toBe(false);
    }
  );

  it("leaves out an open commit's details", async () => {
    const details = Promise.withResolvers<CommitDetailsResult>();
    vi.mocked(commitDetails).mockReturnValueOnce(details.promise);
    const opening = hostPage({ config }).request("git.commitDetails", detailsOf("/r"));
    expect(repositoryReadsRunning()).toBe(false);
    details.resolve(noDetails);
    await opening;
  });

  it("stops counting when the read fails or is cancelled", async () => {
    const page = hostPage({ config });
    vi.mocked(loadCommits).mockRejectedValueOnce(new Error("no such repository"));
    await page.request("git.commits", commitsOf("/r"));
    expect(repositoryReadsRunning()).toBe(false);

    const commits = Promise.withResolvers<CommitPage>();
    vi.mocked(loadCommits).mockReturnValueOnce(commits.promise);
    const reading = page.request("git.commits", commitsOf("/r"), "c");
    expect(repositoryReadsRunning()).toBe(true);
    await page.cancel("c");
    commits.reject(new Error("process killed"));
    await reading;
    expect(repositoryReadsRunning()).toBe(false);
  });
});

describe("graph reads", () => {
  it("pass the request's options and the current settings to the backend", async () => {
    const page = hostPage({ config });

    await page.request("git.commits", commitsOf("/r"));
    await page.request("git.branches", { ...branchesOf("/r"), hiddenRemotes: ["up"] });
    await page.request("git.commitDetails", detailsOf("/r"));

    expect(vi.mocked(loadCommits).mock.calls[0]?.[1]).toStrictEqual({
      branchName: "main",
      maxCommits: 50,
      showRemoteBranches: true,
      dateType: "Commit Date",
      showUncommittedChanges: false,
      showSignatures: false
    });
    expect(vi.mocked(loadBranches).mock.calls[0]?.[1]).toStrictEqual({
      showRemoteBranches: false,
      hiddenRemotes: ["up"]
    });
    expect(vi.mocked(commitDetails).mock.calls[0]?.[1]).toStrictEqual({
      commitHash: HASH,
      dateType: "Commit Date"
    });
    expect(gitClientFactory).toHaveBeenCalledWith("/r", "/opt/git", expect.any(AbortSignal));
  });

  it("show the same date in a file's history as in the graph", async () => {
    vi.mocked(historyQuery).mockResolvedValueOnce({
      kind: "history",
      page: { entries: [], more: false }
    });
    const filter = {
      text: "",
      author: "",
      since: "",
      until: "",
      path: "",
      revision: "",
      follow: false
    };
    const query = { kind: "history" as const, offset: 0, filter };
    await hostPage({ config }).request("git.query", { repo: "/r", query });
    expect(historyQuery).toHaveBeenCalledWith(expect.anything(), query, "Commit Date");
  });

  it("answer with what the backend read, each under the id of its own request", async () => {
    const branches = Promise.withResolvers<BranchList>();
    vi.mocked(loadBranches).mockReturnValueOnce(branches.promise);
    const page = hostPage({ config });

    const reading = page.request("git.branches", branchesOf("/r"), "b");
    // Neither another kind of read nor one of another repository stops those that run.
    expect(await page.request("git.commits", commitsOf("/r"))).toStrictEqual({
      result: noCommits,
      error: null
    });
    expect(await page.request("git.commitDetails", detailsOf("/other"))).toStrictEqual({
      result: noDetails,
      error: null
    });
    expect(signalOf(loadBranches).aborted).toBe(false);
    expect(page.answerTo("b")).toBeUndefined();

    branches.resolve(main);
    expect(await reading).toStrictEqual({ result: main, error: null });
    expect(watched()).toEqual(["/r", "/other"]);
    expect(muteGitRepoWatcher).not.toHaveBeenCalled();
  });

  it.each(graphReads)("of %s have their repository watched", async (method, params) => {
    await hostPage({ config }).request(method, params);
    expect(selectWatchedRepo).toHaveBeenCalledExactlyOnceWith("/r", "/opt/git");
  });

  it.each(graphReads)("of %s report the reason they fail", async (method, params, query) => {
    vi.mocked(query).mockRejectedValueOnce(new Error("Git read failed"));
    expect(await hostPage({ config }).request(method, params)).toEqual({
      result: null,
      error: { message: "Git read failed" }
    });
    expect(muteGitRepoWatcher).not.toHaveBeenCalled();
  });

  it("report a repository that cannot be opened, and recover on retry", async () => {
    // simple-git rejects a directory that no longer exists when the client is created.
    vi.mocked(gitClientFactory).mockImplementationOnce(() => {
      throw new Error("Repository was removed");
    });
    const page = hostPage({ config });
    expect(await page.request("git.commits", commitsOf("/r"))).toEqual({
      result: null,
      error: { message: "Repository was removed" }
    });
    expect(await page.request("git.commits", commitsOf("/r"))).toEqual({
      result: noCommits,
      error: null
    });
  });

  // Decision handler Q6: a watcher that cannot start is logged and does not fail the read.
  it("answer normally when the repository watcher fails to start", async () => {
    const reason = new Error("watch fail");
    vi.mocked(selectWatchedRepo).mockImplementationOnce(() => {
      throw reason;
    });
    const page = hostPage({ config });

    expect(await page.request("git.commits", commitsOf("/w"))).toMatchObject({ error: null });
    expect(await page.request("git.commits", commitsOf("/w"))).toMatchObject({ error: null });

    expect(selectWatchedRepo).toHaveBeenCalledOnce();
    expect(logger.debug).toHaveBeenCalledWith("Unable to select repository: /w", reason);
  });
});

describe("stopping a read", () => {
  it.each(graphReads)(
    "of %s takes its id, and leaves a newer one",
    async (method, params, query) => {
      const older = Promise.withResolvers<never>();
      const newer = Promise.withResolvers<never>();
      vi.mocked(query).mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
      const page = hostPage({ config });
      const first = page.request(method, params, "first");
      const second = page.request(method, params, "second");

      await page.cancel("first");
      expect([signalOf(query, 0).aborted, signalOf(query, 1).aborted]).toEqual([true, false]);
      older.reject(new Error("process killed"));
      expect(await first).toMatchObject({ result: null, error: { code: "cancelled" } });
      expect(page.answerTo("second")).toBeUndefined();

      // The page that closes stops what is left, and hears nothing of it.
      page.close();
      expect(signalOf(query, 1).aborted).toBe(true);
      newer.resolve(undefined as never);
      expect(await second).toBeUndefined();
      expect(page.received).toHaveLength(1);
    }
  );

  it("works for a repository query, which also stops at its page's closing", async () => {
    const untilStopped: typeof repositoryQuery = (git) =>
      new Promise((_resolve, reject) => {
        const { signal } = git as unknown as { signal: AbortSignal };
        signal.addEventListener("abort", () => reject(new Error("killed")), { once: true });
      });
    vi.mocked(repositoryQuery)
      .mockImplementationOnce(untilStopped)
      .mockImplementationOnce(untilStopped);
    const page = hostPage({ config });
    const query = { repo: "/r", query: { kind: "state" as const } };

    const first = page.request("git.query", query, "search");
    await page.cancel("other");
    expect(signalOf(repositoryQuery).aborted).toBe(false);
    await page.cancel("search");
    expect(await first).toMatchObject({ result: null, error: { code: "cancelled" } });

    const second = page.request("git.query", query, "second");
    page.close();
    expect(await second).toBeUndefined();
    expect(signalOf(repositoryQuery, 1).aborted).toBe(true);
    expect(page.received).toHaveLength(1);
  });
});

describe("other reads", () => {
  it("answer the remote settings, or why they could not be read", async () => {
    const settings = { remotes: ["origin"], upstream: null, pushRemote: "origin" };
    vi.mocked(loadRemotes)
      .mockResolvedValueOnce(settings)
      .mockRejectedValueOnce(new Error("no repo"));
    const page = hostPage({ config });
    const ask = { repo: "/r", branchName: null };

    expect(await page.request("git.remotes", ask)).toStrictEqual({ result: settings, error: null });
    expect(loadRemotes).toHaveBeenCalledWith(expect.objectContaining({ repo: "/r" }), null);
    expect(await page.request("git.remotes", ask)).toStrictEqual({
      result: null,
      error: { message: "no repo" }
    });
  });

  it("answer a repository query with its data", async () => {
    const data = { kind: "stashes" as const, stashes: [] };
    vi.mocked(repositoryQuery).mockResolvedValueOnce(data);
    const query = { kind: "stashes" as const };
    expect(await hostPage({ config }).request("git.query", { repo: "/r", query })).toStrictEqual({
      result: data,
      error: null
    });
  });
});

describe("opening a repository", () => {
  it("answers the minimal record when nothing was saved, even if the watcher fails", async () => {
    const reason = new Error("watch fail");
    vi.mocked(selectWatchedRepo).mockImplementationOnce(() => {
      throw reason;
    });
    const page = hostPage();

    expect(await page.request("repo.open", { repo: "/q" })).toEqual({
      result: { columnWidths: null },
      error: null
    });
    expect(logger.debug).toHaveBeenCalledWith("Unable to select repository: /q", reason);
  });

  it("answers what was saved about it", async () => {
    const saved: GitRepoState = { columnWidths: [1, 2, 3, 4], hiddenRemotes: ["up"] };
    const page = hostPage({
      repoManager: { get: (repo) => (repo === "/r" ? saved : undefined) }
    });
    expect(await page.request("repo.open", { repo: "/r" })).toEqual({ result: saved, error: null });
  });

  it("counts as new once the panel was shown again, until the first read", async () => {
    const page = hostPage({ config });
    await page.request("repo.open", { repo: "/r" });
    await page.request("repo.open", { repo: "/r" });
    await page.request("git.commits", commitsOf("/r"));
    expect(watched()).toEqual(["/r"]);

    page.setVisible(false);
    page.setVisible(true);
    expect(page.notified("view.refresh")).toEqual([null]);
    expect(watched()).toEqual(["/r"]);
    await page.request("git.branches", branchesOf("/r"));
    await page.request("git.commits", commitsOf("/r"));
    expect(watched()).toEqual(["/r", "/r"]);
  });

  it("leaves an open commit's details to finish when the panel is shown again", async () => {
    // The page asks again for everything else, but never for these: without their answer the
    // open row would say that it is loading until it is closed.
    const details = Promise.withResolvers<CommitDetailsResult>();
    vi.mocked(commitDetails).mockReturnValueOnce(details.promise);
    const page = hostPage({ config });
    const reading = page.request("git.commitDetails", detailsOf("/r"));

    page.setVisible(false);
    page.setVisible(true);
    await page.request("git.branches", branchesOf("/r"));
    await page.request("git.commits", commitsOf("/r"));

    expect(signalOf(commitDetails).aborted).toBe(false);
    details.resolve(noDetails);
    expect(await reading).toEqual({ result: noDetails, error: null });
  });
});

describe("saving view state", () => {
  it("creates a minimal record for a repository saved for the first time", async () => {
    const setRepoState = vi.fn();
    const page = hostPage({ repoManager: { setRepoState } });

    expect(await page.request("repo.save", { repo: "/new", state: {} })).toEqual({
      result: null,
      error: null
    });

    expect(setRepoState).toHaveBeenCalledExactlyOnceWith("/new", { columnWidths: null });
  });

  it("stores the sent fields as they are over the saved ones", async () => {
    const saved: GitRepoState = { columnWidths: [1, 2], hiddenRemotes: ["x"] };
    const setRepoState = vi.fn();
    const page = hostPage({ repoManager: { get: () => saved, setRepoState } });

    await page.request("repo.save", { repo: "/r", state: { hiddenRemotes: ["z", "a", "a"] } });

    expect(setRepoState).toHaveBeenCalledExactlyOnceWith("/r", {
      columnWidths: [1, 2],
      hiddenRemotes: ["z", "a", "a"]
    });
  });
});
