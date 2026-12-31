import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { normalizeRepoPath } from "@/backend/utils/repoPath";
import {
  addSessionRepo,
  holdsOfferedRepo,
  invalidateWorkspaceScan,
  listRepos,
  scanWorkspaceRepos
} from "@/extension/workspace-scan";

import { git } from "@tests/backend/helpers";

const mocks = vi.hoisted(() => ({
  findGitRepos: vi.fn(),
  folders: [{ uri: { scheme: "file", fsPath: "/ws" } }]
}));
vi.mock("vscode", () => ({
  workspace: {
    get workspaceFolders() {
      return mocks.folders;
    }
  }
}));
vi.mock("@/backend/queries/repoSearch", () => ({ findGitRepos: mocks.findGitRepos }));

beforeEach(() => {
  invalidateWorkspaceScan();
  mocks.findGitRepos.mockReset();
  mocks.folders = [{ uri: { scheme: "file", fsPath: "/ws" } }];
});

it("walks the workspace once until the folders, Git path or depths change", async () => {
  mocks.findGitRepos.mockResolvedValue(["/ws/a"]);
  await expect(scanWorkspaceRepos("git", 1)).resolves.toEqual(["/ws/a"]);
  await scanWorkspaceRepos("git", 1);
  expect(mocks.findGitRepos).toHaveBeenCalledTimes(1);
  expect(mocks.findGitRepos).toHaveBeenCalledWith(["/ws"], "git", 1, 0);

  await scanWorkspaceRepos("git", 2);
  await scanWorkspaceRepos("/usr/bin/git", 2);
  mocks.folders = [{ uri: { scheme: "file", fsPath: "/other" } }];
  await scanWorkspaceRepos("/usr/bin/git", 2);
  expect(mocks.findGitRepos).toHaveBeenCalledTimes(4);
  expect(mocks.findGitRepos).toHaveBeenLastCalledWith(["/other"], "/usr/bin/git", 2, 0);

  await scanWorkspaceRepos("/usr/bin/git", 2, 3);
  await scanWorkspaceRepos("/usr/bin/git", 2, 3);
  expect(mocks.findGitRepos).toHaveBeenCalledTimes(5);
  expect(mocks.findGitRepos).toHaveBeenLastCalledWith(["/other"], "/usr/bin/git", 2, 3);
});

it("walks again after a repository appears or vanishes", async () => {
  mocks.findGitRepos.mockResolvedValue([]);
  await scanWorkspaceRepos("git", 0);
  invalidateWorkspaceScan();
  await scanWorkspaceRepos("git", 0);
  expect(mocks.findGitRepos).toHaveBeenCalledTimes(2);
});

it("does not keep a failed walk", async () => {
  mocks.findGitRepos.mockRejectedValueOnce(new Error("boom")).mockResolvedValueOnce(["/ws/b"]);
  await expect(scanWorkspaceRepos("git", 0)).rejects.toThrow("boom");
  await expect(scanWorkspaceRepos("git", 0)).resolves.toEqual(["/ws/b"]);
  expect(mocks.findGitRepos).toHaveBeenCalledTimes(2);
});

describe("repositories offered by the picker and the Workspace pane", () => {
  let root: string;
  beforeEach(() => {
    root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "ngg-session-")));
  });
  afterEach(() =>
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  );

  function repository(name: string) {
    const repo = normalizeRepoPath(path.join(root, name));
    fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
    return repo;
  }

  it("adds this session's other repositories while they exist", async () => {
    const scanned = repository("scanned");
    const opened = repository("opened from source control");
    mocks.findGitRepos.mockResolvedValue([scanned]);
    addSessionRepo(opened);
    addSessionRepo(scanned);
    expect(await listRepos("git", 1)).toEqual([opened, scanned].toSorted());

    fs.rmSync(path.join(opened, ".git"), { recursive: true });
    expect(await listRepos("git", 1)).toEqual([scanned]);
    fs.mkdirSync(path.join(opened, ".git"));
    expect(await listRepos("git", 1)).toEqual([scanned]);
  });

  it("adds the repositories cloned inside them, up to the nested depth", async () => {
    mocks.findGitRepos.mockResolvedValue([]);
    const opened = normalizeRepoPath(path.join(root, "opened"));
    const nested = normalizeRepoPath(path.join(root, "opened", "libs", "nested"));
    for (const repo of [opened, nested]) {
      fs.mkdirSync(repo, { recursive: true });
      git(["init", "-q"], repo);
    }
    addSessionRepo(opened);
    expect(await listRepos("git", 0, 2)).toEqual([opened, nested]);
    expect(await listRepos("git", 0, 1)).toEqual([opened]);
    expect(await listRepos("git", 0)).toEqual([opened]);
  });

  it("knows which folders hold a repository it offered", async () => {
    mocks.findGitRepos.mockResolvedValue(["/ws/libs/app", "/ws/tool"]);
    const opened = repository("opened");
    addSessionRepo(opened);
    await listRepos("git", 2);

    for (const folder of [
      "/ws/libs/app",
      "/ws/libs",
      "/ws",
      "/",
      "/ws/other/../tool",
      opened,
      root
    ]) {
      expect(holdsOfferedRepo(folder), folder).toBe(true);
    }
    // A folder inside a repository, and one whose name only starts the same, hold none.
    for (const folder of ["/ws/libs/app/src", "/ws/libs/application", "/ws/to", "/elsewhere"]) {
      expect(holdsOfferedRepo(folder), folder).toBe(false);
    }
    expect(holdsOfferedRepo(path.join("/ws", "libs") + path.sep)).toBe(true);

    // What the next answer leaves out is no longer looked for.
    mocks.findGitRepos.mockResolvedValue(["/ws/tool"]);
    invalidateWorkspaceScan();
    await listRepos("git", 2);
    expect(holdsOfferedRepo("/ws/libs")).toBe(false);
  });

  it.each(["", path.sep])("knows a repository opened through a link ending in %j", async (end) => {
    // Git names the repository by where it really is; VS Code names what goes by the link.
    const real = path.join(root, "real");
    const link = path.join(root, "link");
    fs.mkdirSync(real);
    fs.symlinkSync(real, link, "junction");
    mocks.folders = [{ uri: { scheme: "file", fsPath: link + end } }];
    mocks.findGitRepos.mockResolvedValue([normalizeRepoPath(path.join(real, "libs", "app"))]);
    await listRepos("git", 2);

    for (const folder of [link, path.join(link, "libs"), path.join(link, "libs", "app")]) {
      expect(holdsOfferedRepo(folder), folder).toBe(true);
    }
    for (const folder of [path.join(link, "docs"), path.join(link, "libs", "app", "src")]) {
      expect(holdsOfferedRepo(folder), folder).toBe(false);
    }
    expect(holdsOfferedRepo(path.join(real, "libs"))).toBe(true);
  });

  it("keeps watching the latest list when a previous scan answers late", async () => {
    const old = Promise.withResolvers<string[]>();
    mocks.findGitRepos.mockReturnValueOnce(old.promise).mockResolvedValueOnce(["/ws/new"]);
    const previous = listRepos("git", 2);
    invalidateWorkspaceScan();
    await listRepos("git", 2);
    old.resolve(["/ws/old"]);
    await previous;
    expect(holdsOfferedRepo("/ws/new")).toBe(true);
    expect(holdsOfferedRepo("/ws/old")).toBe(false);
  });

  it("searches again only inside the session repositories a change touches", async () => {
    mocks.findGitRepos.mockResolvedValue([]);
    const create = (...parts: string[]) => {
      const repo = normalizeRepoPath(path.join(root, ...parts));
      fs.mkdirSync(repo, { recursive: true });
      git(["init", "-q"], repo);
      return repo;
    };
    const first = create("first");
    const second = create("second");
    addSessionRepo(first);
    addSessionRepo(second);
    expect(await listRepos("git", 0, 2)).toEqual([first, second]);

    // A repository is cloned inside each. Only the one a change was reported in is found: the
    // other repository is not searched again, which takes Git processes for each of them.
    const inFirst = create("first", "libs", "new");
    const inSecond = create("second", "libs", "new");
    invalidateWorkspaceScan([path.join(first, "libs", "new", ".git")]);
    expect(await listRepos("git", 0, 2)).toEqual([first, inFirst, second]);

    // A change around a repository counts for it too, and no place at all counts for every one.
    invalidateWorkspaceScan([path.dirname(second)]);
    expect(await listRepos("git", 0, 2)).toEqual([first, inFirst, second, inSecond]);
    const later = create("first", "libs", "later");
    invalidateWorkspaceScan([path.join(root, "elsewhere")]);
    expect(await listRepos("git", 0, 2)).toEqual([first, inFirst, second, inSecond]);
    invalidateWorkspaceScan();
    expect(await listRepos("git", 0, 2)).toEqual([first, later, inFirst, second, inSecond]);
  });
});
