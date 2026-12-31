import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { selectWatchedRepo, watchGitRepo } from "@/extension/watchers/git-repo.watcher";

import { git, makeRepo } from "@tests/backend/helpers";

type FileHandler = (uri: { fsPath: string }) => void;

const host = vi.hoisted(() => {
  const watchers: { base: string; handlers: Partial<Record<string, FileHandler>> }[] = [];
  return {
    watchers,
    createFileSystemWatcher: (pattern: { base: string }) => {
      const entry = { base: pattern.base, handlers: {} as Partial<Record<string, FileHandler>> };
      watchers.push(entry);
      const on = (kind: string) => (handler: FileHandler) => {
        entry.handlers[kind] = handler;
      };
      return {
        onDidCreate: on("created"),
        onDidChange: on("changed"),
        onDidDelete: on("deleted"),
        dispose() {}
      };
    },
    sent: [] as string[],
    payloads: [] as unknown[],
    /** The user's `files.watcherExclude`, which VS Code leaves out of what it reports. */
    watcherExclude: {} as Record<string, boolean>
  };
});
vi.mock("vscode", () => ({
  workspace: {
    createFileSystemWatcher: host.createFileSystemWatcher,
    getConfiguration: (section: string) => ({
      get: (key: string) =>
        section === "files" && key === "watcherExclude" ? host.watcherExclude : undefined
    })
  },
  RelativePattern: class {
    readonly base: string;
    constructor(base: string) {
      this.base = base;
    }
  }
}));
vi.mock("@/extension/rpc/rpc-notify", () => ({
  rpcNotify: {
    notify: (name: string, payload: unknown) => {
      host.sent.push(name);
      host.payloads.push(payload);
    }
  }
}));
vi.mock("@/extension/util/logger", () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));

let repo = "";
let lifetime: ReturnType<typeof watchGitRepo>;

/** Report a change to `relative`, below the work tree or `base`, as the file system would. */
function touch(relative: string, base = repo) {
  const watcher = host.watchers.find((entry) => entry.base === base)!;
  watcher.handlers["changed"]!({ fsPath: path.join(base, relative) });
}
/** Long enough for the quiet time after an event and for Git to answer about the paths. */
const settled = () => new Promise((resolve) => setTimeout(resolve, 900));

beforeEach(() => {
  repo = makeRepo();
  fs.writeFileSync(path.join(repo, ".gitignore"), "out/\n*.log\n");
  fs.mkdirSync(path.join(repo, "out"));
  fs.writeFileSync(path.join(repo, "out", "bundle.js"), "built");
  fs.writeFileSync(path.join(repo, "server.log"), "line");
  git(["add", ".gitignore"], repo);
  git(["commit", "-q", "-m", "ignore the build"], repo);
  host.watchers.length = 0;
  host.sent = [];
  host.payloads = [];
  host.watcherExclude = { ".git/objects/**": true, "**/.git/subtree-cache/**": true };
  lifetime = watchGitRepo();
  selectWatchedRepo(repo, "git");
});
afterEach(() => {
  lifetime.dispose();
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("sends no refresh for changes to files that Git ignores", async () => {
  // A build that writes its output, or a server its log, changes nothing the graph shows.
  // Each refresh for it is a round of Git processes, and with steady output they never stop.
  touch("out/bundle.js");
  touch("server.log");
  await settled();
  expect(host.sent).toEqual([]);
});

it("refreshes when any of the changed files is one Git does not ignore", async () => {
  touch("out/bundle.js");
  touch("f");
  await settled();
  expect(host.sent).toEqual(["repo.updated"]);
});

it("refreshes for an ignored name that is tracked all the same, and for the ignore file itself", async () => {
  fs.writeFileSync(path.join(repo, "kept.log"), "tracked");
  git(["add", "--force", "kept.log"], repo);
  git(["commit", "-q", "-m", "a log that is tracked"], repo);

  touch("kept.log");
  await settled();
  expect(host.sent).toEqual(["repo.updated"]);

  touch(".gitignore");
  await settled();
  expect(host.sent).toEqual(["repo.updated", "repo.updated"]);
});

it("asks about a folder inside the work tree from that folder", async () => {
  // The graph can show a repository from one of its folders; the paths are then given from it.
  const inner = path.join(repo, "web");
  fs.mkdirSync(path.join(inner, "out"), { recursive: true });
  fs.writeFileSync(path.join(inner, "page.ts"), "tracked");
  git(["add", "web/page.ts"], repo);
  git(["commit", "-q", "-m", "a page"], repo);
  lifetime.dispose();
  host.watchers.length = 0;
  lifetime = watchGitRepo();
  selectWatchedRepo(inner, "git");
  const report = (relative: string) =>
    host.watchers.find((entry) => entry.base === inner)!.handlers["changed"]!({
      fsPath: path.join(inner, relative)
    });

  report("out/page.js");
  await settled();
  expect(host.sent).toEqual([]);

  report("page.ts");
  await settled();
  expect(host.sent).toEqual(["repo.updated"]);
});

it("refreshes without asking when more files changed than is worth asking about", async () => {
  for (let index = 0; index < 150; index++) {
    touch(`out/chunk-${index}.js`);
  }
  await settled();
  expect(host.sent).toEqual(["repo.updated"]);
});

describe("saying that only the work tree changed", () => {
  // Then the page need not read branches, stashes, forecasts and the like again. It believes
  // what it is told, so whatever is not certain is sent as a change to anything.
  const light = () => ({ path: repo, workTree: true });
  const full = () => ({ path: repo });
  const gitDir = () => fs.realpathSync.native(path.join(repo, ".git"));

  /** Wait until the Git directories are watched: the work tree is from the start. */
  const watched = (count = 2) =>
    vi.waitFor(() => expect(host.watchers).toHaveLength(count), { timeout: 10_000 });

  it("is said of a saved file, and of an ignored one saved with it", async () => {
    await watched();
    touch("f");
    await settled();
    touch("out/bundle.js");
    touch("f");
    await settled();
    expect(host.payloads).toStrictEqual([light(), light()]);
  });

  it.each(["index", "refs/heads/main", "config"])(
    "is not said when %s in the Git directory changed too, whichever came first",
    async (file) => {
      await watched();
      touch("f");
      touch(file, gitDir());
      await settled();
      touch(file, gitDir());
      touch("f");
      await settled();
      touch(file, gitDir());
      await settled();
      expect(host.payloads).toStrictEqual([full(), full(), full()]);
    }
  );

  it.each([".gitattributes", "web/.gitattributes", ".mailmap", ".gitconfig"])(
    "is not said of %s, by which Git reads history",
    async (file) => {
      // A merge driver named there decides which branches conflict, and `.mailmap` who wrote what.
      await watched();
      touch("f");
      touch(file);
      await settled();
      expect(host.payloads).toStrictEqual([full()]);
    }
  );

  it("is not said of one of those files either when Git ignores it, saved alone or not", async () => {
    // Such a file can be kept out of the repository by `.git/info/exclude`. Git reads it anyway.
    await watched();
    git(["config", "core.excludesFile", path.join(repo, "excluded")], repo);
    fs.writeFileSync(path.join(repo, "excluded"), ".gitattributes\n");
    touch(".gitattributes");
    await settled();
    touch(".gitattributes");
    touch("f");
    await settled();
    expect(host.payloads).toStrictEqual([full(), full()]);
  });

  it("is not said of a folder, nor of anything that is gone, which may have been one", async () => {
    // A folder moved or deleted is reported without the `.gitattributes` that was in it.
    await watched();
    fs.mkdirSync(path.join(repo, "moved-here"));
    fs.writeFileSync(path.join(repo, "moved-here", ".gitattributes"), "* merge=ours");
    touch("moved-here");
    await settled();
    fs.rmSync(path.join(repo, "moved-here"), { recursive: true });
    touch("moved-here");
    touch("f");
    await settled();
    expect(host.payloads).toStrictEqual([full(), full()]);
  });

  it("is not said when too many files changed to ask about them", async () => {
    await watched();
    for (let index = 0; index < 150; index++) {
      touch(`out/chunk-${index}.js`);
    }
    await settled();
    expect(host.payloads).toStrictEqual([full()]);
  });

  it("is not said when Git could not answer about the files", async () => {
    await watched();
    // Git refuses to look beyond a submodule's folder.
    git(["update-index", "--add", "--cacheinfo", `160000,${"9d".repeat(20)},module`], repo);
    touch("module/inside.txt");
    await settled();
    expect(host.payloads).toStrictEqual([full()]);
  });

  it("is not said of a file that changed before the Git directory was watched", async () => {
    touch("f");
    await watched();
    touch("f");
    await settled();
    expect(host.payloads).toStrictEqual([full()]);
  });

  it("is not said when the Git directory cannot be found", async () => {
    selectWatchedRepo("/nonexistent/repo", "git");
    touch("f", "/nonexistent/repo");
    await settled();
    // Git finds no repository from here, so its directories cannot be watched.
    lifetime.dispose();
    lifetime = watchGitRepo();
    host.watchers.length = 0;
    selectWatchedRepo(repo, path.join(repo, "no-git-here"));
    await settled();
    touch("f");
    await settled();
    expect(host.payloads).toStrictEqual([{ path: "/nonexistent/repo" }, full()]);
  });

  it("is not said of a bare repository, where every file is Git's", async () => {
    const bare = path.join(repo, "bare.git");
    git(["clone", "-q", "--bare", repo, bare], repo);
    host.watchers.length = 0;
    selectWatchedRepo(bare, "git");
    await settled();
    touch("HEAD", bare);
    await settled();
    expect(host.payloads).toStrictEqual([{ path: bare }]);
  });

  it.each(["**/.git/**", "**/.git", ".git/*", "**/.git/refs/**"])(
    "is not said while the settings keep %s from being watched",
    async (pattern) => {
      await watched();
      host.watcherExclude = { "**/.git/objects/**": true, [pattern]: true };
      touch("f");
      await settled();
      host.watcherExclude = { [pattern]: false };
      touch("f");
      await settled();
      expect(host.payloads).toStrictEqual([full(), light()]);
    }
  );
});
