import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { PARSED_OUTPUT_ARGS, PARSED_OUTPUT_CONFIG } from "@/backend/utils/gitProcess";
import { runGit } from "@/backend/utils/runGit";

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
      "log.showRoot=true",
      "log.follow=false",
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
      "--no-optional-locks -c log.showSignature=false -c log.showRoot=true -c log.follow=false " +
        "-c i18n.logOutputEncoding=UTF-8 " +
        "-c status.showUntrackedFiles=all " +
        "-c color.ui=never -c color.branch=never -c color.diff=never -c color.status=never " +
        "-c color.showBranch=never -c color.grep=never"
    );
    expect(PARSED_OUTPUT_ARGS).toHaveLength(23);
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
    const file = path.join(box.folder("files"), "file");
    fs.writeFileSync(file, "");
    expect(() => createGit(file, "git")).toThrow(/does not exist/);
  });

  it("tells which folder, executable and signal it was made with", () => {
    const repo = box.repo();
    const { signal } = new AbortController();
    expect(createGit(repo, "git")).toMatchObject({
      folder: repo,
      gitPath: "git",
      signal: undefined
    });
    expect(createGit(repo, "/usr/bin/git", signal)).toMatchObject({
      gitPath: "/usr/bin/git",
      signal
    });
  });

  it.skipIf(onWindows)("accepts an executable path with spaces and parentheses", async () => {
    const repo = box.repo();
    const portable = path.join(box.folder("portable git"), "Git (portable)", "git");
    fs.mkdirSync(path.dirname(portable));
    fs.symlinkSync(installedGit(), portable);
    const head = await createGit(repo, portable).raw(["rev-parse", "HEAD"]);
    expect(head.trim()).toBe(run(repo, "rev-parse", "HEAD"));
  });

  it("fails when its executable cannot be started", async () => {
    const client = createGit(box.repo(), path.join(MISSING, "git"));
    await expect(client.raw(["rev-parse", "HEAD"])).rejects.toThrow(/ENOENT/);
  });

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
    const reason = new Error("no longer wanted");
    controller.abort(reason);
    await expect(client.raw(["rev-parse", "HEAD"])).rejects.toBe(reason);
  });

  it.skipIf(onWindows)("stops a running command and what it started", async () => {
    const repo = box.repo();
    const controller = new AbortController();
    const started = path.join(box.folder("log"), "started");
    // The stand-in waits for a program of its own, as Git does for SSH or a credential helper.
    const slow = wrapper(`sleep 30 &\necho $! > '${started}'\nwait`);
    const pending = createGit(repo, slow, controller.signal).raw(["fetch"]);
    const reason = new Error("no longer wanted");
    const refused = expect(pending).rejects.toBe(reason);
    const helper = await vi.waitFor(() => {
      const id = Number(fs.readFileSync(started, "utf8"));
      expect(id).toBeGreaterThan(0);
      return id;
    });
    expect(() => process.kill(helper, 0)).not.toThrow();
    controller.abort(reason);
    await refused;
    // Its output is closed by then, and the system forgets the process soon after.
    await vi.waitFor(() => expect(() => process.kill(helper, 0)).toThrow(/ESRCH/));
  });

  it.skipIf(onWindows)("leaves the place of a stopped command to the next one", async () => {
    const repo = box.repo();
    const controller = new AbortController();
    const client = createGit(repo, wrapper("exec sleep 30"), controller.signal);
    // More than run at once: those that wait must fail as well, rather than wait for ever.
    const pending = Array.from({ length: 9 }, () => client.raw(["fetch"]));
    const results = Promise.allSettled(pending);
    controller.abort();
    expect((await results).map(({ status }) => status)).toEqual(Array(9).fill("rejected"));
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

  it("keeps an identity set in it, beside a configuration file", async () => {
    // Development containers name a person this way rather than in a configuration file.
    const repo = box.repo();
    const settings = path.join(box.folder("config"), "gitconfig");
    fs.writeFileSync(settings, "[branchwise]\n\tprobe = from the file\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", settings);
    vi.stubEnv("GIT_AUTHOR_NAME", "Ann");
    vi.stubEnv("GIT_AUTHOR_EMAIL", "ann@example.invalid");
    const client = createGit(repo, "git");
    expect(await client.raw(["config", "--get", "branchwise.probe"])).toBe("from the file\n");
    expect(await runGit(client, ["config", "--get", "branchwise.probe"])).toBe("from the file\n");
    await client.raw(["commit", "-q", "--allow-empty", "-m", "one"]);
    await runGit(client, ["commit", "-q", "--allow-empty", "-m", "two"]);
    expect(run(repo, "log", "-2", "--format=%s %an <%ae>")).toBe(
      "two Ann <ann@example.invalid>\none Ann <ann@example.invalid>"
    );
  });

  it("keeps a repository set in it, as for one whose work tree is a home folder", async () => {
    const repo = box.repo();
    vi.stubEnv("GIT_DIR", path.join(repo, ".git"));
    vi.stubEnv("GIT_WORK_TREE", repo);
    const elsewhere = createGit(box.folder("elsewhere"), "git");
    expect(await elsewhere.raw(["log", "--format=%s"])).toBe("init\n");
    expect(await runGit(elsewhere, ["log", "--format=%s"])).toBe("init\n");
  });

  describe("does not hold what Git told its editor, when that was `code --wait`", () => {
    /**
     * Run a Git command in `cwd` whose editor leaves its environment behind, and give this
     * process the variables Git set in it, as a VS Code started as that editor has them.
     */
    function startedAsEditorOf(cwd: string, ...args: string[]) {
      const file = path.join(box.folder("editor"), "variables");
      execFileSync("git", args, {
        cwd,
        stdio: "pipe",
        env: { ...process.env, GIT_EDITOR: `env -0 > '${file}'; echo message >` }
      });
      const names = [];
      for (const line of fs.readFileSync(file, "utf8").split("\0")) {
        const [name = "", ...value] = line.split("=");
        if (/^GIT_(?!EDITOR$)/.test(name) && process.env[name] !== value.join("=")) {
          vi.stubEnv(name, value.join("="));
          names.push(name);
        }
      }
      return names;
    }

    it.skipIf(onWindows)("for a commit: its index, author and date", async () => {
      const repo = box.repo();
      writeFile(repo, "f", "second");
      const identity = ["--author=Other <other@example.invalid>", "--date=2001-02-03T04:05:06Z"];
      const once = ["-c", "user.name=Once", "-c", "user.email=once@example.invalid"];
      const names = startedAsEditorOf(repo, ...once, "commit", "-a", ...identity);
      expect(names).toEqual(expect.arrayContaining(["GIT_INDEX_FILE", "GIT_AUTHOR_DATE"]));

      // The index named there was the lock file of that commit, which is gone by now.
      const client = createGit(repo, "git");
      expect(await client.raw(["status", "--porcelain"])).toBe("");
      expect(await runGit(client, ["status", "--porcelain"])).toBe("");

      await client.raw(["commit", "-q", "--allow-empty", "-m", "one"]);
      await runGit(client, ["commit", "-q", "--allow-empty", "-m", "two"]);
      const written = run(repo, "log", "-2", "--format=%an <%ae> %as").split("\n");
      const today = run(repo, "log", "-1", "--format=%cs");
      expect(written).toEqual([`T <t@t.com> ${today}`, `T <t@t.com> ${today}`]);
    });

    it.skipIf(onWindows)("for a linked worktree: its repository", async () => {
      const repo = box.repo();
      const tree = path.join(box.folder("trees"), "linked");
      run(repo, "worktree", "add", "-q", tree);
      const other = box.repo();
      run(other, "commit", "-q", "--allow-empty", "-m", "another repository");
      vi.stubEnv("GIT_AUTHOR_NAME", "Ann");
      // This editor writes no commit, so Git names no index to it, nor an author.
      expect(startedAsEditorOf(tree, "tag", "--annotate", "v1")).toContain("GIT_DIR");

      const client = createGit(other, "git");
      expect(await client.raw(["log", "-1", "--format=%s"])).toBe("another repository\n");
      expect(await runGit(client, ["log", "-1", "--format=%s"])).toBe("another repository\n");
      await client.raw(["commit", "-q", "--allow-empty", "-m", "one"]);
      expect(await client.raw(["log", "-1", "--format=%an %s"])).toBe("Ann one\n");
    });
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
    // machine looks like when the last of a large output is still in the pipe.
    const client = createGit(repo, "git");
    const output = await client.raw(["late"]);
    expect(output.split("\n").filter(Boolean)).toStrictEqual(["early", "late"]);
  });

  it("takes a command that prints nothing for an answer, even one that fails", async () => {
    const client = createGit(repo, "git");
    // The second exits with 1 and says nothing, which is an answer as well.
    expect(await client.raw(["stash", "list"])).toBe("");
    expect(await client.raw(["config", "--get", "no.such"])).toBe("");
  });

  it("still fails with what a command says on standard error alone", async () => {
    const client = createGit(repo, "git");
    // Git says the rest in the user's language.
    await expect(client.raw(["cat-file", "-e", "no-such"])).rejects.toThrow(/no-such/);
  });
});
