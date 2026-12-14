import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { simpleGit } from "simple-git";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import {
  createGit,
  gitClientFactory,
  gitProcessOf,
  PARSED_OUTPUT_ARGS,
  PARSED_OUTPUT_CONFIG,
  writeLocalConfig
} from "@/backend/gitClient";

import { makeRepo } from "@tests/backend/helpers";
import { recordingGit } from "@tests/backend/queries/loadCommits/fixtures";
import { onWindows, run, sandbox, writeFile } from "@tests/backend/sandbox";

const box = sandbox();
const MISSING = path.join(path.parse(process.cwd()).root, "ngg-no-such-folder", "inner");

/** The Git executable on the PATH, as an absolute path. */
function installedGit() {
  return onWindows
    ? execFileSync("where", ["git"], { encoding: "utf8" }).split(/\r?\n/)[0]!.trim()
    : execFileSync("sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
}

/** The function `console.warn` is right now, to show that `createGit` put it back. */
// eslint-disable-next-line no-console -- These tests are about console output.
const currentWarn = () => console.warn;

/** What the client says the top level is, as Git on the command line would print it. */
const topLevel = (repo: string) => `${run(repo, "rev-parse", "--show-toplevel")}\n`;

/** A shell script at `bin/git` that runs `body`, where `$GIT` is the real Git. */
function wrapper(body: string) {
  const file = path.join(box.folder("bin"), "git");
  fs.writeFileSync(file, `#!/bin/sh\nGIT='${installedGit()}'\n${body}\n`, { mode: 0o755 });
  return file;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the settings every process starts with", () => {
  it("are exactly these, in this order", () => {
    expect(PARSED_OUTPUT_CONFIG).toEqual([
      "log.showSignature=false",
      "i18n.logOutputEncoding=UTF-8",
      "status.showUntrackedFiles=all",
      "color.ui=never",
      "color.branch=never",
      "color.diff=never",
      "color.status=never",
      "color.showBranch=never",
      "color.grep=never"
    ]);
    // Tests strip this prefix from recorded processes, so a change must be deliberate.
    expect(PARSED_OUTPUT_ARGS.join(" ")).toBe(
      "--no-optional-locks -c log.showSignature=false -c i18n.logOutputEncoding=UTF-8 " +
        "-c status.showUntrackedFiles=all " +
        "-c color.ui=never -c color.branch=never -c color.diff=never -c color.status=never " +
        "-c color.showBranch=never -c color.grep=never"
    );
    expect(PARSED_OUTPUT_ARGS).toHaveLength(19);
  });

  it.skipIf(onWindows)("precede each command", async () => {
    const repo = box.repo();
    const recorder = recordingGit(box.folder("bin"));
    await createGit(repo, recorder.gitPath).raw(["rev-parse", "HEAD"]);
    expect(recorder.runs()).toEqual(["rev-parse HEAD"]);
  });

  it("override the repository's colour and untracked-file settings", async () => {
    const repo = box.repo();
    run(repo, "config", "status.showUntrackedFiles", "no");
    run(repo, "config", "color.ui", "always");
    writeFile(repo, "untracked", "new");
    const client = createGit(repo, "git");
    expect(await client.raw(["status", "--porcelain"])).toBe("?? untracked\n");
    expect(await client.raw(["branch"])).toBe("* main\n");
  });
});

describe("createGit", () => {
  it("returns Git's output untrimmed", async () => {
    const repo = box.repo();
    expect(await createGit(repo, "git").raw(["rev-parse", "--abbrev-ref", "HEAD"])).toBe("main\n");
  });

  it("throws at once for a folder that does not exist", () => {
    expect(() => createGit(MISSING, "git")).toThrow(/does not exist/);
    expect(() => gitClientFactory(MISSING, "git")).toThrow(/does not exist/);
  });

  it.skipIf(onWindows)(
    "accepts an executable path with spaces and parentheses silently",
    async () => {
      const repo = box.repo();
      const portable = path.join(box.folder("portable git"), "Git (portable)", "git");
      fs.mkdirSync(path.dirname(portable));
      fs.symlinkSync(installedGit(), portable);
      const warn = vi.spyOn(console, "warn");
      const original = currentWarn();

      const client = createGit(repo, portable);
      expect(currentWarn()).toBe(original);
      expect((await client.raw(["rev-parse", "HEAD"])).trim()).toBe(run(repo, "rev-parse", "HEAD"));

      expect(() => createGit(MISSING, portable)).toThrow(/does not exist/);
      expect(currentWarn()).toBe(original);
      expect(warn).not.toHaveBeenCalled();
    }
  );

  it.skipIf(onWindows)("runs at most six processes at once", async () => {
    const repo = box.repo();
    const log = path.join(box.folder("log"), "events");
    const slow = wrapper(
      `echo start >> '${log}'\nsleep 0.5\n"$GIT" "$@"\nstatus=$?\necho end >> '${log}'\nexit $status`
    );
    const client = createGit(repo, slow);
    await Promise.all(Array.from({ length: 14 }, () => client.raw(["rev-parse", "HEAD"])));

    let running = 0;
    let most = 0;
    for (const event of fs.readFileSync(log, "utf8").split("\n").filter(Boolean)) {
      running += event === "start" ? 1 : -1;
      most = Math.max(most, running);
    }
    expect(running).toBe(0);
    expect(most).toBe(6);
  });

  it("refuses commands once its signal is aborted", async () => {
    const repo = box.repo();
    const controller = new AbortController();
    const client = createGit(repo, "git", controller.signal);
    controller.abort();
    await expect(client.raw(["rev-parse", "HEAD"])).rejects.toThrow(/Abort already signaled/);
  });

  it.skipIf(onWindows)("stops a running command when its signal is aborted", async () => {
    const repo = box.repo();
    const controller = new AbortController();
    // Git itself never runs: the stand-in only waits, as a slow command would.
    const client = createGit(repo, wrapper("exec sleep 5"), controller.signal);
    const pending = client.raw(["rev-parse", "HEAD"]);
    setTimeout(() => controller.abort(), 50);
    await expect(pending).rejects.toThrow(/Abort signal received/);
  });
});

describe("Git's environment", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("reaches every command, so that settings given in it count as in a terminal", async () => {
    // A container often trusts its mounted folders this way (`safe.directory`), and a proxy,
    // a certificate bundle or another global configuration file is named the same way.
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "branchwise.probe");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "from the environment");
    const repo = makeRepo();
    try {
      expect(await createGit(repo, "git").raw(["config", "--get", "branchwise.probe"])).toBe(
        "from the environment\n"
      );
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not hand Git an editor or a pager from it", async () => {
    vi.stubEnv("PAGER", "false");
    vi.stubEnv("EDITOR", "false");
    const repo = makeRepo();
    try {
      // `var` prints what Git would run: the variables are not there, so Git's own default is.
      const client = createGit(repo, "git");
      expect(await client.raw(["var", "GIT_PAGER"])).not.toBe("false\n");
      expect(await client.raw(["log", "--format=%s"])).toBe("init\n");
    } finally {
      fs.rmSync(repo, { recursive: true, force: true });
    }
  });
});

describe("local config writes", () => {
  it("permits the exact section or setting being written without simple-git warnings", async () => {
    const repo = box.repo();
    const git = createGit(repo, "git");
    const warnings = vi.spyOn(process, "emitWarning");
    await writeLocalConfig(git, "--add", "branch.my.topic.remote", "origin");
    await writeLocalConfig(git, "--remove-section", "branch.my.topic");
    await writeLocalConfig(git, "--replace-all", "remote.team/project.url", ".");
    expect(run(repo, "config", "--get", "remote.team/project.url")).toBe(".");
    expect(run(repo, "config", "--local", "--list")).not.toContain("branch.my.topic.remote");
    expect(warnings.mock.calls.map(([warning]) => String(warning)).join("\n")).not.toContain(
      "simple-git: configuration key"
    );
  });

  it("keeps the client's cancellation signal for the write", async () => {
    const repo = box.repo();
    const controller = new AbortController();
    const git = createGit(repo, "git", controller.signal);
    controller.abort();
    await expect(writeLocalConfig(git, "--add", "remote.pushDefault", "main")).rejects.toThrow();
    expect(run(repo, "config", "--local", "--list")).not.toContain("remote.pushdefault");
  });
});

describe("gitProcessOf", () => {
  it("reports the executable and signal a client was made with", () => {
    const repo = box.repo();
    const plain = gitProcessOf(createGit(repo, "git"));
    expect(plain).toEqual({ gitPath: "git" });
    expect(plain !== undefined && "abort" in plain).toBe(false);

    const signal = new AbortController().signal;
    const cancellable = gitProcessOf(createGit(repo, "/usr/bin/git", signal));
    expect(cancellable?.gitPath).toBe("/usr/bin/git");
    expect(cancellable?.abort).toBe(signal);
  });

  it("knows nothing of clients made elsewhere", () => {
    expect(gitProcessOf(simpleGit(box.repo()))).toBeUndefined();
  });
});

describe("gitClientFactory", () => {
  it("keeps one client until the folder or executable changes", async () => {
    const first = box.repo();
    const second = box.repo();
    const signal = new AbortController().signal;
    const factory = gitClientFactory(first, "git", signal);
    const original = factory.getInstance();
    expect(factory.getInstance()).toBe(original);

    factory.setRepo(second);
    const moved = factory.getInstance();
    expect(moved).not.toBe(original);
    expect(await moved.raw(["rev-parse", "--show-toplevel"])).toBe(topLevel(second));
    expect(gitProcessOf(moved)?.abort).toBe(signal);
    expect(await original.raw(["rev-parse", "--show-toplevel"])).toBe(topLevel(first));

    const executable = installedGit();
    factory.setGitPath(executable);
    const rebuilt = factory.getInstance();
    expect(rebuilt).not.toBe(moved);
    expect(gitProcessOf(rebuilt)).toEqual({ gitPath: executable, abort: signal });
    expect(await rebuilt.raw(["rev-parse", "--show-toplevel"])).toBe(topLevel(second));
  });

  it("keeps the current client when a replacement cannot be made", () => {
    const factory = gitClientFactory(box.repo(), "git");
    const current = factory.getInstance();
    expect(() => factory.setRepo(MISSING)).toThrow(/does not exist/);
    expect(factory.getInstance()).toBe(current);
  });
});

describe("reading a command's output", () => {
  let repo = "";

  beforeAll(() => {
    repo = makeRepo();
    execFileSync("git", ["config", "alias.late", "!sh -c '(sleep 1; echo late) & echo early'"], {
      cwd: repo
    });
  });

  afterAll(() => {
    fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("waits for all of it, even when it arrives after Git has exited", async () => {
    // The alias's shell leaves a child writing to Git's output after Git exits: what a busy
    // machine looks like when the last of a large output is still in the pipe. simple-git's
    // default treated a process as finished 50 ms after it exited and dropped the rest.
    const client = createGit(repo, "git");
    const output = await client.raw(["late"]);
    expect(output.split("\n").filter(Boolean)).toStrictEqual(["early", "late"]);
  });
});
