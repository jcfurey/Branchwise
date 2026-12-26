import * as fs from "node:fs";
import * as path from "node:path";

import { describe, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadCommits } from "@/backend/queries/loadCommits";
import { readGit } from "@/backend/utils/runGit";

import {
  commit,
  defaults,
  git,
  type GraphInput,
  recordingGit,
  repoA,
  useTempDirs
} from "@tests/backend/queries/loadCommits/fixtures";

vi.mock(import("@/backend/utils/runGit"), { spy: true });

const tempDir = useTempDirs();
const posix = process.platform !== "win32";

const FORMAT = "--format=%H%x00%P%x00%an%x00%ae%x00%at%x00%s";
const LOG = `--no-replace-objects log -z --max-count=301 ${FORMAT} --date-order --stdin`;
/** Asks once per folder where the files are that give commits other parents. */
const GRAFTS = "rev-parse --git-path shallow --git-path info/grafts";
const STATUS = "status --porcelain=v1 -z --untracked-files=all";
/** The read of the page's commits that finds the signed ones. */
const COMMITS = "--no-replace-objects cat-file --batch --buffer";

/** The Git processes one load runs, through a Git executable that records them. */
async function processes(input: GraphInput, dirty = false) {
  const { repo, S } = repoA(tempDir());
  if (dirty) {
    fs.writeFileSync(path.join(repo, "untracked"), "");
  }
  const recorder = recordingGit(tempDir());
  const result = await loadCommits(createGit(repo, recorder.gitPath), input);
  return { S, result, runs: recorder.runs(), tips: lastTips() };
}

/** The commits that the last read of the history started from. */
const lastTips = () => vi.mocked(readGit).mock.lastCall?.[2]?.split("\n").slice(0, -1);

describe.runIf(posix)("Git processes", () => {
  it("runs show-ref, log, status and cat-file once each, with the client's Git", async () => {
    const { S, result, runs, tips } = await processes(defaults);
    expect(result.commits).toHaveLength(2);
    // The reads before the log run side by side, so they start in either order. So do those after.
    expect(runs.slice(0, 2).toSorted()).toEqual([GRAFTS, "show-ref -d --head"]);
    expect(runs[2]).toBe(LOG);
    expect(tips?.[0]).toBe(S);
    expect(runs.slice(3).toSorted()).toEqual([COMMITS, STATUS]);
  });

  it("runs only show-ref and status for a graph whose commits did not change", async () => {
    const { repo } = repoA(tempDir());
    const recorder = recordingGit(tempDir());
    const first = await loadCommits(createGit(repo, recorder.gitPath), defaults);
    const before = recorder.runs().length;
    expect(await loadCommits(createGit(repo, recorder.gitPath), defaults)).toEqual(first);
    expect(recorder.runs().slice(before)).toEqual(["show-ref -d --head", STATUS]);
  });

  it("runs no status when the row is off", async () => {
    const { runs } = await processes(
      { ...defaults, showRemoteBranches: false, showUncommittedChanges: false },
      true
    );
    expect(runs.slice(0, 3).toSorted()).toEqual([
      "for-each-ref --count=1 --format=%(refname) refs/replace/",
      GRAFTS,
      "show-ref --heads --tags -d --head"
    ]);
    expect(runs.slice(3)).toEqual([LOG, COMMITS]);
  });

  it("reads no commits again when the signature marks are off", async () => {
    const { runs } = await processes({ ...defaults, showSignatures: false });
    expect(runs.slice(0, 2).toSorted()).toEqual([GRAFTS, "show-ref -d --head"]);
    expect(runs.slice(2)).toEqual([LOG, STATUS]);
  });

  it("asks for the commit date and starts from the commit of a filtered branch", async () => {
    const { S, runs, tips } = await processes({
      ...defaults,
      branchName: "main",
      dateType: "Commit Date",
      maxCommits: 1
    });
    expect(runs.slice(0, 2).toSorted()).toEqual([GRAFTS, "show-ref -d --head"]);
    expect(runs[2]).toBe(LOG.replace("%at", "%ct").replace("=301", "=2"));
    expect(tips).toEqual([S]);
    expect(runs.slice(3).toSorted()).toEqual([COMMITS, STATUS]);
  });

  it("adds the two visibility processes only when a remote is hidden", async () => {
    const { runs } = await processes({ ...defaults, hiddenRemotes: ["origin"] });
    expect(runs.slice(0, 4).toSorted()).toEqual(
      [
        "for-each-ref --format=%(refname) refs/remotes/",
        "remote",
        GRAFTS,
        "show-ref -d --head"
      ].toSorted()
    );
    expect(runs[4]).toBe(LOG);
    expect(runs.slice(5).toSorted()).toEqual([COMMITS, STATUS]);
    const off = await processes({
      ...defaults,
      showRemoteBranches: false,
      hiddenRemotes: ["origin"],
      showUncommittedChanges: false
    });
    expect(off.runs).toHaveLength(5);
  });

  it("starts no history from the branches that patterns hide, and lists the branches once", async () => {
    const { repo, S } = repoA(tempDir());
    git(repo, ["remote", "add", "origin", "."]);
    git(repo, ["checkout", "-q", "--orphan", "wip"]);
    const wip = commit(repo, "hidden", 1_700_000_200);
    git(repo, ["update-ref", "refs/remotes/origin/bot/x", "wip"]);
    git(repo, ["checkout", "-q", "main"]);
    const recorder = recordingGit(tempDir());
    await loadCommits(createGit(repo, recorder.gitPath), {
      ...defaults,
      hiddenBranchPatterns: [" bot/* ", "", "wip"],
      showUncommittedChanges: false
    });
    const runs = recorder.runs();
    expect(runs.slice(0, 4).toSorted()).toEqual(
      [
        "for-each-ref --format=%(HEAD)%(refname)%00%(symref) refs/heads/ refs/remotes/",
        "remote",
        GRAFTS,
        "show-ref -d --head"
      ].toSorted()
    );
    expect(runs.slice(4)).toEqual([LOG, COMMITS]);
    expect(lastTips()).toContain(S);
    expect(lastTips()).not.toContain(wip);
  });
});

describe("cancellation", () => {
  it("starts no Git process for a request that was already cancelled", async () => {
    const { repo } = repoA(tempDir());
    const recorder = posix ? recordingGit(tempDir()) : undefined;
    const client = createGit(repo, recorder?.gitPath ?? "git", AbortSignal.abort());
    await expect(loadCommits(client, defaults)).rejects.toThrow("Abort already signaled");
    expect(recorder?.runs() ?? []).toEqual([]);
  });

  it("rejects when the request is cancelled while Git runs", async () => {
    const { repo } = repoA(tempDir());
    const controller = new AbortController();
    const load = loadCommits(createGit(repo, "git", controller.signal), defaults);
    controller.abort();
    await expect(load).rejects.toThrow(/^Abort (already signaled|signal received)$/);
  });
});
