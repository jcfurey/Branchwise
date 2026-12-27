import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { SimpleGit } from "simple-git";
import { describe, expect, it, vi } from "vitest";

import { checkoutBranch } from "@/backend/actions/branch";
import {
  checkoutCommit,
  cherrypickCommit,
  resetToCommit,
  revertCommit
} from "@/backend/actions/commit";
import { mergeBranch } from "@/backend/actions/merge";
import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { loadAmendPlan, loadRewordPlan } from "@/backend/queries/editCommit";
import { loadBatchPlan } from "@/backend/queries/history";
import { loadOperationKind, loadRebasePlan, loadStashes } from "@/backend/queries/repository";
import { loadBulkSyncPlan, loadFastForwardPlan } from "@/backend/queries/workflows";
import type { RepositoryAction } from "@/backend/types";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";
import { onWindows } from "@tests/backend/sandbox";

const repo = freshRepo((dir) => {
  git(["checkout", "-qb", "topic"], dir);
  writeFileSync(path.join(dir, "local.txt"), "incoming");
  git(["add", "local.txt"], dir);
  git(["commit", "-qm", "incoming file"], dir);
  git(["checkout", "-q", "main"], dir);
  git(["remote", "add", "origin", "."], dir);
  git(["update-ref", "refs/remotes/origin/main", "topic"], dir);
  git(["branch", "--set-upstream-to=origin/main", "main"], dir);
  writeFileSync(path.join(dir, ".git", "info", "exclude"), "local.txt\n");
  writeFileSync(path.join(dir, "local.txt"), "private local changes");
});
const head = () => gitOutput(["rev-parse", "HEAD"], repo());

describe("ignored files in the path of an incoming tracked file", () => {
  it("allows a merge that respects a file deletion on our side", async () => {
    // Both branches started with local.txt. We stopped tracking it and kept a private copy.
    git(["reset", "--soft", "topic"], repo());
    git(["commit", "-qm", "stop tracking local.txt"], repo());
    const next = gitOutput(
      ["commit-tree", "topic^{tree}", "-p", "topic", "-m", "other work"],
      repo()
    );
    git(["branch", "-f", "topic", next], repo());
    await mergeBranch(
      createGit(repo(), "git"),
      { branchName: "topic", createNewCommit: true },
      "git"
    );
    expect(gitOutput(["rev-parse", "HEAD^2"], repo())).toBe(next);
    expect(gitOutput(["ls-files", "local.txt"], repo())).toBe("");
    expect(readFileSync(path.join(repo(), "local.txt"), "utf8")).toBe("private local changes");
  });

  it.each([
    "branch",
    "commit",
    "tracking branch",
    "update",
    "pull",
    "fast-forward",
    "merge"
  ] as const)("keeps local data during %s", async (operation) => {
    const client = createGit(repo(), "git");
    const start = head();
    const change = async () => {
      switch (operation) {
        case "branch":
          return checkoutBranch(client, { branchName: "topic", remoteBranch: null });
        case "commit":
          return checkoutCommit(client, { commitHash: gitOutput(["rev-parse", "topic"], repo()) });
        case "tracking branch":
          return checkoutBranch(client, { branchName: "local-copy", remoteBranch: "origin/main" });
        case "update":
          return checkoutBranch(client, { branchName: "main", remoteBranch: "origin/main" });
        case "pull": {
          const { syncs } = await loadBulkSyncPlan(client, "pull");
          if (syncs.length !== 1) {
            throw new Error("Unexpected number of syncs");
          }
          return runRepositoryAction(
            client,
            { kind: "sync", operation: "pull", plan: syncs[0]!, setUpstream: false, force: false },
            "git"
          );
        }
        case "fast-forward": {
          const { branches } = await loadFastForwardPlan(client);
          if (branches.length !== 1) {
            throw new Error("Unexpected number of branches");
          }
          return runRepositoryAction(client, { kind: "fastForward", branches }, "git");
        }
        case "merge":
          return mergeBranch(client, { branchName: "topic", createNewCommit: true }, "git");
      }
    };
    await expect.soft(change()).rejects.toThrow(/local.txt/);
    expect.soft(head()).toBe(start);
    expect(readFileSync(path.join(repo(), "local.txt"), "utf8")).toBe("private local changes");
  });
});

describe("an ignored folder of very many files", () => {
  const project = freshRepo((dir) => {
    git(["checkout", "-qb", "topic"], dir);
    writeFileSync(path.join(dir, "modules"), "incoming");
    git(["add", "modules"], dir);
    git(["commit", "-qm", "a file"], dir);
    git(["checkout", "-q", "main"], dir);
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "modules\n");
    mkdirSync(path.join(dir, "modules"));
    writeFileSync(path.join(dir, "modules", "0"), "mine");
  });

  it("is named by the refusal to put a file in its place", async () => {
    const client = createGit(project(), "git");
    const commitHash = gitOutput(["rev-parse", "topic"], project());
    // Making this many files takes too long, so that only Git's list of them is long.
    const files = Array.from({ length: 300_000 }, (_, at) => `modules/${at}\0`).join("");
    const raw = client.raw.bind(client) as (args: string[]) => Promise<string>;
    const list = async (args: string[]) => (args.includes("--others") ? files : raw(args));
    vi.spyOn(client, "raw").mockImplementation(list as unknown as SimpleGit["raw"]);
    await expect(resetToCommit(client, { commitHash, resetMode: "hard" })).rejects.toThrow(
      "modules/0, modules/1, "
    );
    expect(readFileSync(path.join(project(), "modules", "0"), "utf8")).toBe("mine");
  });
});

describe("ignored files that a merge finds inside another repository", () => {
  const clone = freshRepo((dir) => {
    git(["checkout", "-qb", "topic"], dir);
    mkdirSync(path.join(dir, "lib"));
    writeFileSync(path.join(dir, "lib", "f"), "incoming");
    writeFileSync(path.join(dir, "lib", "new"), "incoming");
    git(["add", "lib"], dir);
    git(["commit", "-qm", "incoming folder"], dir);
    git(["checkout", "-q", "main"], dir);
    writeFileSync(path.join(dir, ".git", "info", "exclude"), "lib\n");
    mkdirSync(path.join(dir, "lib"));
    git(["init", "-q"], path.join(dir, "lib"));
  });
  const merge = () =>
    mergeBranch(createGit(clone(), "git"), { branchName: "topic", createNewCommit: true }, "git");

  it("refuses to merge over a file of an ignored clone, and names its folder", async () => {
    writeFileSync(path.join(clone(), "lib", "f"), "nested work");
    const start = gitOutput(["rev-parse", "HEAD"], clone());
    await expect(merge()).rejects.toThrow(/repository.*: lib\/\. Move/);
    expect(gitOutput(["rev-parse", "HEAD"], clone())).toBe(start);
    expect(readFileSync(path.join(clone(), "lib", "f"), "utf8")).toBe("nested work");
  });

  it("merges beside the files of an ignored clone", async () => {
    writeFileSync(path.join(clone(), "lib", "own"), "nested work");
    await merge();
    expect(readFileSync(path.join(clone(), "lib", "own"), "utf8")).toBe("nested work");
    expect(readFileSync(path.join(clone(), "lib", "f"), "utf8")).toBe("incoming");
  });
});

/** Git counts such files neither as tracked nor as untracked, and does not ask before it writes. */
describe("files in the folder of a submodule that is not initialized", () => {
  // topic, checked out: init, the submodule lib. Each other branch has files in its place.
  const project = freshRepo((dir) => {
    const files = { file: "lib", same: "lib/folder/note", inside: "lib/folder", beside: "lib/new" };
    const link = `160000,${gitOutput(["rev-parse", "HEAD"], dir)},lib`;
    git(["checkout", "-qb", "topic"], dir);
    git(["update-index", "--add", "--cacheinfo", link], dir);
    git(["commit", "-qm", "submodule"], dir);
    for (const [branch, file] of Object.entries(files)) {
      git(["checkout", "-qb", branch, "topic"], dir);
      git(["rm", "-q", "--cached", "lib"], dir);
      rmSync(path.join(dir, "lib"), { recursive: true, force: true });
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), "theirs");
      git(["add", file], dir);
      git(["commit", "-qm", branch], dir);
      git(["update-ref", `refs/remotes/origin/${branch}`, branch], dir);
    }
    git(["remote", "add", "origin", "."], dir);
    git(["checkout", "-q", "-f", "topic"], dir);
    rmSync(path.join(dir, "lib"), { recursive: true, force: true });
    mkdirSync(path.join(dir, "lib", "folder"), { recursive: true });
    writeFileSync(path.join(dir, "lib", "folder", "note"), "mine");
  });
  const at = (revision: string) => gitOutput(["rev-parse", revision], project());
  const actions = {
    "a hard reset": (client: SimpleGit, branch: string) =>
      resetToCommit(client, { commitHash: at(branch), resetMode: "hard" }),
    "a checkout of a commit": (client: SimpleGit, branch: string) =>
      checkoutCommit(client, { commitHash: at(branch) }),
    "a checkout of a branch": (client: SimpleGit, branchName: string) =>
      checkoutBranch(client, { branchName, remoteBranch: null }),
    "a checkout of a remote branch": (client: SimpleGit, branch: string) =>
      checkoutBranch(client, { branchName: "copy", remoteBranch: `origin/${branch}` }),
    "a fast-forward to a remote branch": (client: SimpleGit, branch: string) =>
      checkoutBranch(client, { branchName: "topic", remoteBranch: `origin/${branch}` }),
    "a pull": async (client: SimpleGit, branch: string) => {
      git(["branch", "--quiet", `--set-upstream-to=origin/${branch}`, "topic"], project());
      const { syncs } = await loadBulkSyncPlan(client, "pull");
      const action = { kind: "sync", operation: "pull", setUpstream: false, force: false } as const;
      await runRepositoryAction(client, { ...action, plan: syncs[0]! }, "git");
    },
    "a fast-forward": async (client: SimpleGit, branch: string) => {
      git(["branch", "--quiet", `--set-upstream-to=origin/${branch}`, "topic"], project());
      const { branches } = await loadFastForwardPlan(client);
      await runRepositoryAction(client, { kind: "fastForward", branches }, "git");
    },
    "a merge": (client: SimpleGit, branchName: string) =>
      mergeBranch(client, { branchName, createNewCommit: true }, "git"),
    "a cherry-pick": (client: SimpleGit, branch: string) =>
      cherrypickCommit(client, { commitHash: at(branch), parentIndex: 0 })
  };

  it.each(Object.entries(actions))("are kept by %s", async (_name, action) => {
    const client = createGit(project(), "git");
    const note = () => readFileSync(path.join(project(), "lib", "folder", "note"), "utf8");
    const start = at("HEAD");
    for (const branch of ["file", "same", "inside"]) {
      // eslint-disable-next-line no-await-in-loop
      await expect(action(client, branch), branch).rejects.toThrow(": lib/. Move");
      expect(at("HEAD")).toBe(start);
      expect(note()).toBe("mine");
    }
    // Git writes other files beside them.
    await action(client, "beside");
    expect(readFileSync(path.join(project(), "lib", "new"), "utf8")).toBe("theirs");
    expect(note()).toBe("mine");
  });

  it.each(Object.entries(actions))(
    "are kept by %s when the submodule is initialized, until its folder is empty",
    async (_name, action) => {
      const lib = path.join(project(), "lib");
      git(["clone", "-q", "--no-checkout", project(), path.join(project(), "clone")], project());
      renameSync(path.join(project(), "clone", ".git"), path.join(lib, ".git"));
      git(["checkout", "-q", "-f", at("HEAD:lib")], lib);
      // Without this, a pull and a fast-forward are not offered while it holds untracked files.
      git(["config", "diff.ignoreSubmodules", "all"], project());
      const start = at("HEAD");
      const change = () => action(createGit(project(), "git"), "file");
      await expect(change()).rejects.toThrow(": lib/. Move");
      expect(at("HEAD")).toBe(start);
      expect(readFileSync(path.join(lib, "folder", "note"), "utf8")).toBe("mine");

      // As the refusal advises. Without the folder, Git would count the submodule as deleted.
      git(["config", "--unset", "diff.ignoreSubmodules"], project());
      rmSync(lib, { recursive: true, maxRetries: 5, retryDelay: 100 });
      mkdirSync(lib);
      await change();
      expect(readFileSync(lib, "utf8")).toBe("theirs");
    }
  );
});

/** Local settings that were committed once, and which a later commit stopped tracking. */
describe("an ignored file that commits an action replays or visits still track", () => {
  const at = (revision: string) => gitOutput(["rev-parse", revision], project());
  const write = (file: string, text: string) => writeFileSync(path.join(project(), file), text);
  const commit = (file: string, text = file, message = file, dir = project()) => {
    writeFileSync(path.join(dir, file), text);
    git(["add", "--force", "--", file], dir);
    git(["commit", "-qm", message], dir);
  };
  const untrack = (dir = project()) => {
    git(["rm", "-q", "--cached", ".env"], dir);
    git(["commit", "-qm", "stop tracking .env"], dir);
  };
  // main: init, zero, .env, one, stop tracking .env, two, three
  const project = freshRepo((dir) => {
    writeFileSync(path.join(dir, ".git", "info", "exclude"), ".env\nbuild\n");
    commit("zero", "zero", "zero", dir);
    commit(".env", "SECRET=1", "commit .env by mistake", dir);
    commit("one", "one", "one", dir);
    untrack(dir);
    commit("two", "two", "two", dir);
    commit("three", "three", "three", dir);
    writeFileSync(path.join(dir, ".env"), "my local secrets");
    mkdirSync(path.join(dir, "build"));
    writeFileSync(path.join(dir, "build", "output"), "built");
  });
  const client = () => createGit(project(), "git");
  const run = (action: RepositoryAction) => runRepositoryAction(client(), action, "git");
  const batch = async (operation: "cherry-pick" | "revert", ...revisions: string[]) =>
    run({
      kind: "batch",
      operation,
      plan: await loadBatchPlan(client(), revisions.map(at)),
      mainline: 1
    });
  const cherryPick = (revision: string, parentIndex = 0) =>
    cherrypickCommit(client(), { commitHash: at(revision), parentIndex });
  const revert = (revision: string) =>
    revertCommit(client(), { commitHash: at(revision), parentIndex: 0 });
  const reword = async (revision: string) =>
    run({
      kind: "reword",
      plan: await loadRewordPlan(client(), at(revision)),
      message: "a better message"
    });
  /** An interactive rebase that gives the `index`th commit after `base` another action. */
  const replay = async (base: string, index: number, action: "squash" | "reword" | "drop") => {
    const plan = await loadRebasePlan(client(), base);
    plan.entries[index]!.action = action;
    plan.entries[index]!.message += ", in other words";
    return run({ kind: "interactiveRebase", plan });
  };
  const rebase = (onto: string) =>
    run({ kind: "rebase", branch: "main", onto, expectedHead: at("main") });
  const bisect = (good: string, bad: string) =>
    run({ kind: "bisectStart", good: at(good), bad: at(bad), expectedHead: at("HEAD") });
  const pop = async () => {
    const [newest] = await loadStashes(client());
    return run({ kind: "stash", operation: "pop", stash: newest!, reinstateIndex: false });
  };
  /** Make commits on a new branch `side` from `start`, and go back to main and its local file. */
  const onSide = (start: string, make: () => void) => {
    git(["checkout", "-q", "-b", "side", start], project());
    make();
    git(["checkout", "-q", "main"], project());
    write(".env", "my local secrets");
  };
  const mergeSide = () => {
    git(["merge", "-q", "--no-ff", "--no-edit", "side"], project());
    write(".env", "my local secrets");
  };
  const nothing = () => {};
  const state = async () => ({
    main: at("main"),
    head: gitOutput(["rev-parse", "--symbolic-full-name", "HEAD"], project()),
    status: gitOutput(["status", "--porcelain"], project()),
    stashes: gitOutput(["stash", "list"], project()),
    operation: await loadOperationKind(client()),
    env: readFileSync(path.join(project(), ".env"), "utf8"),
    build: readFileSync(path.join(project(), "build", "output"), "utf8")
  });

  it.each<[name: string, setup: () => void, act: () => Promise<unknown>]>([
    ["a new message for an older commit", nothing, () => reword("HEAD~3")],
    [
      "an amend of an older commit",
      () => {
        write("one", "one, amended");
        git(["add", "one"], project());
      },
      async () => run({ kind: "amendCommit", plan: await loadAmendPlan(client(), at("HEAD~3")) })
    ],
    ["a squash of older commits", nothing, () => replay("HEAD~6", 2, "squash")],
    ["a rebase that drops the commit in between", nothing, () => replay("HEAD~6", 3, "drop")],
    [
      "a rebase onto a branch with the file",
      () => onSide("main~6", () => commit(".env", "SECRET=2")),
      () => rebase("side")
    ],
    [
      "a rebase of commits that add the file and remove it again",
      () => onSide("main~6", () => commit("side")),
      () => rebase("side")
    ],
    [
      "a rebase in place that makes a merge again",
      () => {
        onSide("main~1", () => commit("side"));
        mergeSide();
      },
      () => rebase("HEAD~5")
    ],
    ["a cherry-pick of a commit that adds the file", nothing, () => cherryPick("HEAD~4")],
    [
      "a cherry-pick of a commit that changes the file",
      () => onSide("main~3", () => commit(".env", "SECRET=2")),
      () => cherryPick("side")
    ],
    [
      "a cherry-pick of a merge that brings the file",
      () =>
        onSide("main~6", () => {
          commit(".env", "SECRET=2");
          git(["checkout", "-q", "-b", "merged", "main~6"], project());
          git(["merge", "-q", "--no-ff", "--no-edit", "side"], project());
        }),
      () => cherryPick("merged", 1)
    ],
    [
      "a cherry-pick of several commits",
      () =>
        onSide("main~6", () => {
          commit("side");
          commit(".env", "SECRET=2");
          untrack();
        }),
      () => batch("cherry-pick", "side~2", "side~1", "side")
    ],
    ["a revert of the commit that stopped tracking it", nothing, () => revert("HEAD~2")],
    ["a revert of several commits", nothing, () => batch("revert", "HEAD", "HEAD~2")],
    [
      "a stash that holds the file",
      () => {
        git(["add", "--force", ".env"], project());
        git(["stash", "push", "-q"], project());
        write(".env", "my local secrets");
      },
      pop
    ],
    ["a bisect across the commits that track the file", nothing, () => bisect("HEAD~6", "HEAD")],
    [
      "a bisect among commits that all track the file",
      () => onSide("main~3", () => commit("later")),
      () => bisect("HEAD~4", "side")
    ],
    [
      "a bisect across a branch from before the file was ignored",
      () => {
        onSide("main~3", () => commit("later"));
        mergeSide();
      },
      () => bisect("HEAD^1", "HEAD")
    ]
  ])("is kept by %s", async (_, setup, act) => {
    setup();
    const before = await state();
    await expect.soft(act()).rejects.toThrow(/could be overwritten.* \.env$/);
    expect(await state()).toEqual(before);
  });

  it.each<[name: string, setup: () => void, act: () => Promise<unknown>]>([
    ["a new message for a later commit", nothing, () => reword("HEAD~1")],
    ["a rebase that changes later commits only", nothing, () => replay("HEAD~6", 4, "reword")],
    ["a rebase that drops the last commit", nothing, () => replay("HEAD~6", 5, "drop")],
    ["a squash into the commit after the file", nothing, () => replay("HEAD~6", 4, "squash")],
    [
      "a squash into the commit that stopped tracking it",
      nothing,
      () => replay("HEAD~4", 2, "squash")
    ],
    ["a squash into a later commit", nothing, () => replay("HEAD~6", 5, "squash")],
    [
      "a rebase onto a branch without the file",
      () => onSide("main~1", () => commit("side")),
      () => rebase("side")
    ],
    [
      "a cherry-pick of another commit",
      () => onSide("main", () => commit("side")),
      () => cherryPick("side")
    ],
    ["a revert of another commit", nothing, () => revert("HEAD~1")],
    [
      "a stash of another file",
      () => {
        write("one", "one, edited");
        git(["stash", "push", "-q"], project());
      },
      pop
    ],
    ["a bisect of later commits", nothing, () => bisect("HEAD~2", "HEAD")]
  ])("does not stop %s", async (_, setup, act) => {
    setup();
    const before = await state();
    await act();
    const after = await state();
    expect(after).toMatchObject({ env: before.env, build: before.build });
    expect(after).not.toEqual(before);
  });

  it.skipIf(onWindows)(
    "bisects without reading all that the merges on the way changed",
    async () => {
      // Each merge differs from its second parent in everything that main changed meanwhile, which
      // in a long history adds up to more text than one string can hold.
      onSide("main~1", () => commit("side"));
      mergeSide();
      const wrapper = path.join(project(), ".git", "git-wrapper");
      const read = path.join(project(), ".git", "read");
      writeFileSync(read, "");
      writeFileSync(
        wrapper,
        `#!/bin/sh\ncase " $* " in *" diff-tree "*) git "$@" | tee -a '${read}' ;; *) exec git "$@" ;; esac\n`
      );
      chmodSync(wrapper, 0o755);
      const [good, bad] = [at("HEAD~2"), at("HEAD")];
      await runRepositoryAction(
        createGit(project(), wrapper),
        { kind: "bisectStart", good, bad, expectedHead: bad },
        wrapper
      );
      expect(await loadOperationKind(client())).toBe("bisect");
      expect(readFileSync(read, "utf8")).toBe("");
    }
  );

  it("does not stop a rebase onto a commit the branch already contains", async () => {
    const before = await state();
    await rebase("HEAD~5");
    expect(await state()).toEqual(before);
  });
});
