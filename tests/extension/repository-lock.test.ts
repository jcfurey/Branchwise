import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { gitClientFactory } from "@/backend/gitClient";
import { loadRemotes } from "@/backend/queries/loadRemotes";
import type { RemoteSettings, RepositoryAction } from "@/backend/types";
import {
  muteGitRepoWatcher,
  selectWatchedRepo,
  unmuteGitRepoWatcher
} from "@/extension/watchers/git-repo.watcher";

import { hostPage } from "@tests/extension/host-page";

vi.mock("vscode", () => ({ workspace: { textDocuments: [] } }));
// The real client factory, watched: it refuses missing folders as it does in the extension.
vi.mock("@/backend/gitClient", { spy: true });
vi.mock("@/backend/actions/repository", () => ({ runRepositoryAction: vi.fn() }));
vi.mock("@/backend/queries/loadRemotes", () => ({ loadRemotes: vi.fn() }));
vi.mock("@/extension/watchers/git-repo.watcher");

const BUSY = "Another Git operation is running in this repository. Wait for it to finish.";
const MISSING = "Cannot use simple-git on a directory that does not exist";

let root: string;
let one: string;
let two: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "branchwise-lock-"));
  one = join(root, "one");
  two = join(root, "two");
  mkdirSync(join(one, "sub", "nested"), { recursive: true });
  mkdirSync(two);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const push: RepositoryAction = { kind: "pushTag", tagName: "v1", remote: "origin" };
/** What the tests try while another action runs. */
const tag: RepositoryAction = {
  kind: "addTag",
  tagName: "v1",
  commitHash: "HEAD",
  lightweight: true,
  message: ""
};
/** An action whose other fields do not matter here. */
const only = (kind: RepositoryAction["kind"], fields: object = {}) =>
  ({ kind, ...fields }) as RepositoryAction;

/** The kinds of the actions that got as far as Git, in order. */
const ran = () => vi.mocked(runRepositoryAction).mock.calls.map(([, action]) => action.kind);

/** Make the next action run until the result is settled, whether it is cancelled or not. */
function hold() {
  const work = Promise.withResolvers<void>();
  vi.mocked(runRepositoryAction).mockReturnValueOnce(work.promise);
  return work;
}

/** The abort signal of the Git client made last, which is the one the running action uses. */
function latestSignal(): AbortSignal {
  const signal = vi.mocked(gitClientFactory).mock.lastCall?.[2];
  if (signal === undefined) {
    throw new Error("No client was made with a signal");
  }
  return signal;
}

describe("cancelling an action", () => {
  it("needs the id of its request", async () => {
    vi.mocked(runRepositoryAction).mockImplementationOnce(() => {
      const signal = latestSignal();
      // Fails as simple-git does once its signal fires.
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(new Error("process killed")), { once: true });
      });
    });
    const page = hostPage();

    const pushing = page.request("git.action", { repo: one, action: push }, "p");
    const signal = latestSignal();
    await page.cancel("other");
    expect(signal.aborted).toBe(false);
    await page.cancel("p");
    expect(signal.aborted).toBe(true);

    expect(await pushing).toEqual({
      result: null,
      error: { message: "The Git operation was cancelled.", code: "cancelled" }
    });
    expect(page.received).toHaveLength(1);
    // The Safety Net has a client that nobody can cancel, to write down how far it got.
    expect(vi.mocked(gitClientFactory).mock.calls).toEqual([
      [one, "git", undefined],
      [one, "git", signal]
    ]);
  });

  it("still reports success when the backend finishes despite the cancel", async () => {
    const work = hold();
    const page = hostPage();

    const pushing = page.act(one, push, "p");
    await page.cancel("p");
    work.resolve();

    expect(await pushing).toBeNull();
    expect(page.received).toHaveLength(1);
  });
});

describe("the repository lock", () => {
  it("refuses a second action in the same repository until the first settles", async () => {
    const work = hold();
    const page = hostPage();
    const pushing = page.act(one, push);

    expect(await page.act(one, tag)).toBe(BUSY);
    expect(ran()).toEqual(["pushTag"]);
    expect(await page.act(two, tag)).toBeNull();

    work.resolve();
    expect(await pushing).toBeNull();
    expect(await page.act(one, tag)).toBeNull();
    expect(ran()).toEqual(["pushTag", "addTag", "addTag"]);
  });

  it.each(["success", "failure"])(
    "is kept across closing and reopening the page, and released after %s",
    async (outcome) => {
      const work = hold();
      const page = hostPage();
      const pushing = page.act(one, push, "p");
      const signal = latestSignal();
      page.close();
      const reopened = hostPage();

      try {
        // A new page can reuse an id without cancelling the old page's request.
        await reopened.cancel("p");
        expect(signal.aborted).toBe(false);
        expect(await reopened.act(one + "/", tag)).toBe(BUSY);
        expect(ran()).toEqual(["pushTag"]);
        expect(await reopened.act(two, tag)).toBeNull();
      } finally {
        if (outcome === "success") {
          work.resolve();
        } else {
          work.reject(new Error("Push failed"));
        }
        // The page that asked is gone, so nobody hears how the push ended.
        expect(await pushing).toBeUndefined();
      }

      expect(await reopened.act(one, tag)).toBeNull();
      expect(ran()).toEqual(["pushTag", "addTag", "addTag"]);
      reopened.close();
    }
  );

  it("answers an action in a missing folder with simple-git's refusal and releases it", async () => {
    const missing = join(root, "missing");
    const page = hostPage();

    expect(await page.act(missing, tag)).toBe(MISSING);
    expect(await page.act(missing, tag)).toBe(MISSING);

    expect(runRepositoryAction).not.toHaveBeenCalled();
    expect(vi.mocked(muteGitRepoWatcher).mock.calls).toEqual([[missing], [missing]]);
    expect(vi.mocked(unmuteGitRepoWatcher).mock.calls).toEqual([[missing], [missing]]);
  });

  it("is released after a failed action", async () => {
    vi.mocked(runRepositoryAction).mockRejectedValueOnce(new Error("conflict"));
    const page = hostPage();

    expect(await page.act(one, push)).toBe("conflict");
    expect(await page.act(one, tag)).toBeNull();
  });

  // Decision handler Q4: the lock compares normalized paths, as the submodule checks do.
  it.each([
    ["trailing separator", "/"],
    ["dot segments", "/../one/."]
  ])("treats a spelling with %s as the same repository", async (_case, suffix) => {
    const work = hold();
    const page = hostPage();

    const pushing = page.act(one, push);
    expect(await page.act(one + suffix, tag)).toBe(BUSY);
    expect(await page.act(two, tag)).toBeNull();
    expect(ran()).toEqual(["pushTag", "addTag"]);
    work.resolve();
    await pushing;
  });

  it("covers the submodules below a running submodule action", async () => {
    const sibling = one + "-sibling";
    mkdirSync(sibling);
    const work = hold();
    const page = hostPage();
    const updating = page.act(one, only("submodule", { path: "sub" }));

    expect(await page.act(join(one, "sub"), tag)).toBe(BUSY);
    expect(await page.act(join(one, "sub", "nested"), tag)).toBe(BUSY);
    expect(ran()).toEqual(["submodule"]);
    expect(await page.act(sibling, tag)).toBeNull();

    work.resolve();
    expect(await updating).toBeNull();
  });

  it("refuses a submodule action while a submodule below it is busy", async () => {
    const work = hold();
    const page = hostPage();
    const pushing = page.act(join(one, "sub"), push);

    expect(await page.act(one, only("submodulePointer", { path: "sub" }))).toBe(BUSY);
    expect(ran()).toEqual(["pushTag"]);
    // An ordinary action in the parent repository does not touch the submodule.
    expect(await page.act(one, tag)).toBeNull();

    work.resolve();
    await pushing;
  });

  it("lets file views and previews run alongside each other and alongside a mutation", async () => {
    const mutation = hold();
    const page = hostPage();
    const pushing = page.act(one, push);
    const firstView = hold();
    const view = page.act(one, only("viewWorkingTreeFile"));

    // Overlapping views, all while the push and the first view run.
    const views = ["viewWorkingTreeFile", "viewRangeFile", "viewHistoricalFile"] as const;
    const answers = await Promise.all([
      ...views.map((kind) => page.act(one, only(kind))),
      page.act(one, only("previewFileRestore", { plan: { destination: "a" } }))
    ]);
    expect(answers).toEqual([null, null, null, null]);

    // A view does not hold the repository either.
    mutation.resolve();
    await pushing;
    expect(await page.act(one, tag)).toBeNull();
    firstView.resolve();
    expect(await view).toBeNull();
  });
});

describe("the watcher", () => {
  it("is muted in an action's own repository, even if another one is selected meanwhile", async () => {
    const work = hold();
    const page = hostPage();

    const pushing = page.act(one, push);
    await page.request("repo.open", { repo: two });
    expect(selectWatchedRepo).toHaveBeenCalledExactlyOnceWith(two, "git");
    expect(muteGitRepoWatcher).toHaveBeenCalledExactlyOnceWith(one);
    expect(unmuteGitRepoWatcher).not.toHaveBeenCalled();
    work.resolve();
    expect(await pushing).toBeNull();

    expect(unmuteGitRepoWatcher).toHaveBeenCalledExactlyOnceWith(one);
    expect(gitClientFactory).toHaveBeenCalledWith(one, "git", expect.any(AbortSignal));
    const [git, action] = vi.mocked(runRepositoryAction).mock.calls[0]!;
    expect(action).toEqual(push);
    expect(git).toBe(vi.mocked(gitClientFactory).mock.results[1]!.value.getInstance());
  });

  it("is not muted for a refused action", async () => {
    const work = hold();
    const page = hostPage();

    const pushing = page.act(one, push);
    expect(await page.act(one, tag)).toBe(BUSY);
    expect(muteGitRepoWatcher).toHaveBeenCalledOnce();
    expect(unmuteGitRepoWatcher).not.toHaveBeenCalled();
    work.resolve();
    await pushing;
  });

  it("is left running while an action only opens an editor", async () => {
    const page = hostPage();
    expect(
      await page.act(one, { kind: "viewWorkingTreeFile", path: "f", group: "unstaged" })
    ).toBeNull();
    expect(muteGitRepoWatcher).not.toHaveBeenCalled();
    expect(unmuteGitRepoWatcher).not.toHaveBeenCalled();
  });
});

it("keeps an action running when its page closes, but stops its reads", async () => {
  const work = hold();
  const remotes = Promise.withResolvers<RemoteSettings>();
  vi.mocked(loadRemotes).mockReturnValueOnce(remotes.promise);
  const page = hostPage();

  const pushing = page.act(one, push);
  const pushed = latestSignal();
  const reading = page.request("git.remotes", { repo: one, branchName: null });
  const read = latestSignal();
  page.close();
  page.close();

  expect([pushed.aborted, read.aborted]).toEqual([false, true]);
  work.resolve();
  remotes.resolve({ remotes: ["origin"], upstream: null, pushRemote: null });
  await Promise.all([pushing, reading]);
  expect(page.received).toEqual([]);
});

// Decision handler Q2: a page that cannot receive never costs an unhandled error.
describe("answering a page that is gone", () => {
  let unhandled: unknown[];
  const record = (reason: unknown) => unhandled.push(reason);
  beforeEach(() => {
    unhandled = [];
    process.on("unhandledRejection", record);
  });
  afterEach(() => {
    process.off("unhandledRejection", record);
  });

  it.each([
    [
      "throws",
      () => {
        throw new Error("Webview is disposed");
      }
    ],
    ["rejects", () => Promise.reject(new Error("Webview is disposed"))]
  ])("survives a post that %s", async (_how, post) => {
    const page = hostPage({ post });

    await expect(page.request("repo.open", { repo: one })).resolves.toBeUndefined();
    await expect(page.act(one, tag)).resolves.toBeUndefined();
    page.setVisible(false);
    page.setVisible(true);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(page.post).toHaveBeenCalled();
    expect(ran()).toEqual(["addTag"]);
    expect(unmuteGitRepoWatcher).toHaveBeenCalledExactlyOnceWith(one);
    expect(unhandled).toEqual([]);
  });
});
