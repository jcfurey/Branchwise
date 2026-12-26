import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import {
  muteGitRepoWatcher,
  selectWatchedRepo,
  setGraphVisible,
  unmuteGitRepoWatcher,
  watchGitRepo
} from "@/extension/watchers/git-repo.watcher";

import { git, makeRepo } from "@tests/backend/helpers";

type FileHandler = (uri: { fsPath: string }) => void;
type Kind = "created" | "changed" | "deleted";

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
    notify: vi.fn()
  };
});
vi.mock("vscode", () => ({
  workspace: {
    createFileSystemWatcher: host.createFileSystemWatcher,
    getConfiguration: () => ({ get: () => undefined })
  },
  RelativePattern: class {
    readonly base: string;
    constructor(base: string) {
      this.base = base;
    }
  }
}));
vi.mock("@/extension/rpc/rpc-notify", () => ({ rpcNotify: { notify: host.notify } }));
vi.mock("@/extension/util/logger", () => ({ logger: { debug: vi.fn(), warn: vi.fn() } }));

const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));

let repo = "";
let gitDir = "";
let lifetime: ReturnType<typeof watchGitRepo>;
beforeEach(async () => {
  vi.clearAllMocks();
  repo = makeRepo();
  gitDir = fs.realpathSync.native(path.join(repo, ".git"));
  fs.mkdirSync(path.join(repo, "sub"));
  fs.writeFileSync(path.join(repo, "sub", "gone"), "1");
  git(["add", "."], repo);
  git(["commit", "-q", "-m", "a file the action deletes"], repo);
  host.watchers.length = 0;
  lifetime = watchGitRepo();
  selectWatchedRepo(repo, "git");
  await vi.waitFor(() => expect(host.watchers).toHaveLength(2), { timeout: 10_000 });
});
afterEach(() => {
  setGraphVisible(true);
  lifetime.dispose();
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

/** Report what happened to `file` to the watcher of the directory it is in. */
function report(file: string, kind: Kind) {
  const base = file.startsWith(gitDir + path.sep) ? gitDir : repo;
  host.watchers.find((entry) => entry.base === base)!.handlers[kind]!({ fsPath: file });
}

/**
 * Run an action of the graph that deletes a file and moves the branch. Its own events arrive a
 * little after it has ended, as VS Code reports them.
 */
async function act() {
  muteGitRepoWatcher(repo);
  git(["reset", "-q", "--hard", "HEAD~1"], repo);
  await wait(5);
  unmuteGitRepoWatcher(repo);
  await wait(90);
  report(path.join(repo, "sub", "gone"), "deleted");
  report(path.join(repo, "sub"), "deleted");
  report(path.join(gitDir, "index"), "changed");
  report(path.join(gitDir, "refs", "heads", "main"), "changed");
}

// The page reads the repository as soon as the action is answered. The files that change after
// that read, within the quiet period, are the user's, and only a refresh brings them in.

it("sends nothing for the events of the action itself, not even for a file it deleted", async () => {
  await act();
  await wait(2500);
  expect(host.notify).not.toHaveBeenCalled();
});

it.each<[string, { workTree?: true }, () => [string, Kind]]>([
  [
    "saved",
    { workTree: true },
    () => {
      fs.writeFileSync(path.join(repo, "f"), "regenerated");
      return [path.join(repo, "f"), "changed"];
    }
  ],
  [
    // What is gone may have been a folder, whose contents are not reported.
    "deleted",
    {},
    () => {
      fs.rmSync(path.join(repo, "f"));
      return [path.join(repo, "f"), "deleted"];
    }
  ],
  [
    // The folder that the action deleted counts as well, as the one around it has changed since.
    "moved in with an old date",
    {},
    () => {
      const file = path.join(repo, "restored");
      fs.writeFileSync(file, "old");
      fs.utimesSync(file, 1000, 1000);
      return [file, "created"];
    }
  ]
])(
  "refreshes once for a file %s during the quiet period, when it ends",
  async (_name, only, change) => {
    await act();
    await wait(500);
    report(...change());
    await wait(500);
    expect(host.notify).not.toHaveBeenCalled();
    await wait(1500);
    expect(host.notify).toHaveBeenCalledExactlyOnceWith("repo.updated", {
      path: repo,
      ...only
    });
  }
);

it("refreshes for a commit made in a terminal during the quiet period", async () => {
  await act();
  await wait(300);
  git(["commit", "-q", "--allow-empty", "-m", "in a terminal"], repo);
  report(path.join(gitDir, "refs", "heads", "main"), "changed");
  await wait(2000);
  expect(host.notify).toHaveBeenCalledExactlyOnceWith("repo.updated", { path: repo });
});

it("leaves a change to the reads that follow the next action, when one has begun", async () => {
  await act();
  fs.writeFileSync(path.join(repo, "f"), "saved between two actions");
  report(path.join(repo, "f"), "changed");
  muteGitRepoWatcher(repo);
  await wait(2000);
  unmuteGitRepoWatcher(repo);
  await wait(2000);
  expect(host.notify).not.toHaveBeenCalled();
});

it("sends nothing once the graph is hidden, or shows another repository", async () => {
  await act();
  fs.writeFileSync(path.join(repo, "f"), "saved");
  report(path.join(repo, "f"), "changed");
  setGraphVisible(false);
  setGraphVisible(true);
  await wait(2000);
  expect(host.notify).not.toHaveBeenCalled();

  muteGitRepoWatcher(repo);
  unmuteGitRepoWatcher(repo);
  await wait(20);
  fs.writeFileSync(path.join(repo, "f"), "saved again");
  report(path.join(repo, "f"), "changed");
  lifetime.dispose();
  await wait(2000);
  expect(host.notify).not.toHaveBeenCalled();
});
