import { type ChildProcess, execFile, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";

import type { SimpleGit } from "simple-git";

import { gitEnvironment, gitFolderOf, gitProcessOf, PARSED_OUTPUT_ARGS } from "@/backend/gitClient";

type GitResult = { stdout: Buffer; stderr: string; code: number };

/**
 * Start Git in `cwd` and collect its output. On POSIX, a process that can be stopped gets its
 * own process group, so stopping it also stops the SSH or credential helper Git runs.
 */
function start(
  binary: string,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: { input?: Uint8Array; stoppable?: boolean; codes?: number[]; reads?: boolean } = {}
) {
  const codes = options.codes ?? [0];
  const child = spawn(binary, [...PARSED_OUTPUT_ARGS, ...args], {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
    detached: options.stoppable === true && process.platform !== "win32"
  });
  const done = new Promise<GitResult>((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
    child.on("error", reject);
    child.on("close", (code) => {
      const result = {
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr).toString(),
        code: code ?? -1
      };
      if (code !== null && codes.includes(code)) {
        resolve(result);
      } else {
        // A command that failed may have said why on either stream. One that only reads has
        // said it on standard error; what it printed before failing is half an answer.
        const said = options.reads ? [result.stderr] : [result.stdout.toString(), result.stderr];
        const message = said.filter(Boolean).join("\n");
        reject(new Error(message || `git ${args[0] ?? ""} exited with ${code}`));
      }
    });
  });
  // A Git that ends before it has read all its input fails the write. Its exit status and
  // output already say how the command went; without a listener the failed write would be
  // raised as an uncaught exception instead, outside every request.
  child.stdin.on("error", () => {});
  child.stdin.end(options.input);
  return { child, done };
}

/**
 * Stop a Git process and every process it started. On Windows, `git.exe` in `Git\cmd` is a
 * launcher for the real Git, so killing only the launcher would leave Git running.
 */
function killTree(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) {
    return;
  }
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }, () => {});
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

/** How long a stopped command may take to be gone before it is no longer waited for. */
const GONE_WITHIN_MS = 5000;

const topLevels = new WeakMap<SimpleGit, Promise<string>>();

/**
 * The work tree's top level. A client is made for one request in one folder, so it asks Git once
 * and remembers the answer; a failure, as from a cancelled request, is not remembered.
 */
function topLevel(git: SimpleGit): Promise<string> {
  let answer = topLevels.get(git);
  if (answer === undefined) {
    answer = git.raw(["rev-parse", "--show-toplevel"]).then((output) => output.replace(/\n$/, ""));
    topLevels.set(git, answer);
    answer.catch(() => topLevels.delete(git));
  }
  return answer;
}

/**
 * Where read-only commands run: the work tree's top level or, since a bare repository has no work
 * tree to run in, the Git directory itself. A caller that runs many commands asks once.
 */
export async function readDirectory(git: SimpleGit) {
  return topLevel(git).catch(async () =>
    (await git.raw(["rev-parse", "--absolute-git-dir"])).replace(/\n$/, "")
  );
}

/**
 * Run Git with exact exit-code handling, for commands with editors or stdout-only failures, and
 * for network commands. Git never prompts on a terminal, which nobody can answer here; it fails
 * instead. Cancelling the client's abort signal stops the process and those it started. With
 * `untilGone`, the answer then waits for them to end, so that the caller can tidy up after them.
 * `input` goes to the command's standard input.
 */
export async function runGit(
  git: SimpleGit,
  args: string[],
  binary = gitProcessOf(git)?.gitPath ?? "git",
  env: NodeJS.ProcessEnv = gitEnvironment(),
  untilGone = false,
  input = ""
) {
  const options = { untilGone, input: Buffer.from(input) };
  return runIn(await topLevel(git), git, args, binary, env, options);
}

/**
 * Run a read-only Git command in the client's own folder, with nothing between its arguments
 * and Git, and return what it prints. simple-git reads the arguments itself first and refuses a
 * command when one of them holds the name of an option it guards, such as `--template` or
 * `--upload-pack`, even inside a value attached to another option: text to search changes for
 * (`-S--template`), or the file of a line history (`-L1,5:docs/--template.md`). Commands that
 * carry a person's text that way are read here. Cancelling the client's signal stops the process.
 * `input` goes to the command's standard input, such as revisions for `--stdin`.
 */
export async function readGit(git: SimpleGit, args: string[], input?: string) {
  const cwd = gitFolderOf(git) ?? (await readDirectory(git));
  return runIn(cwd, git, args, gitProcessOf(git)?.gitPath ?? "git", gitEnvironment(), {
    reads: true,
    ...(input === undefined ? {} : { input: Buffer.from(input) })
  });
}

async function runIn(
  cwd: string,
  git: SimpleGit,
  args: string[],
  binary: string,
  env: NodeJS.ProcessEnv,
  { untilGone = false, ...options }: { input?: Uint8Array; reads?: boolean; untilGone?: boolean }
) {
  const signal = gitProcessOf(git)?.abort;
  signal?.throwIfAborted();
  const { child, done } = start(binary, args, cwd, env, {
    ...options,
    stoppable: signal !== undefined
  });
  const { promise: stopped, reject } = Promise.withResolvers<never>();
  const stop = () => {
    killTree(child);
    reject(signal?.reason ?? new Error("Aborted"));
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return (await Promise.race([done, stopped])).stdout.toString();
  } catch (error) {
    if (untilGone && signal?.aborted) {
      await Promise.race([done.catch(() => {}), delay(GONE_WITHIN_MS, null, { ref: false })]);
    }
    throw error;
  } finally {
    // A stopped process still settles later.
    done.catch(() => {});
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Run a command that only reads, and return what it printed and how it ended. Cancelling the
 * client's signal stops it, and the answer waits until the process is gone: a caller may then
 * delete the folder the command was writing to.
 */
async function collect(
  git: SimpleGit,
  args: string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  options: { input?: Uint8Array; codes?: number[] } = {}
) {
  const { gitPath = "git", abort: signal } = gitProcessOf(git) ?? {};
  signal?.throwIfAborted();
  const { child, done } = start(gitPath, args, cwd, env, {
    ...options,
    stoppable: signal !== undefined
  });
  const stop = () => killTree(child);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    return await done;
  } catch (error) {
    // A stopped command fails without a reason of its own.
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener("abort", stop);
  }
}

/** Store `content` byte for byte as a Git blob, without filters, and return its object ID. */
export async function writeBlob(git: SimpleGit, content: Buffer) {
  const binary = gitProcessOf(git)?.gitPath ?? "git";
  const { done } = start(
    binary,
    ["hash-object", "-w", "--no-filters", "--stdin"],
    await topLevel(git),
    gitEnvironment(),
    { input: content }
  );
  return (await done).stdout.toString().trim();
}

/**
 * Run a Git command that takes its revisions or instructions on standard input (`--stdin`), such
 * as `rev-list` or `update-ref`. Any number of them fits there, where the command line is limited
 * to 32,767 characters on Windows. Bytes go in unchanged, such as a file's text in its own encoding.
 * `codes` are the exit statuses that count as an answer, for a command that answers with one,
 * and `cwd` the folder to run in when the caller knows it, which saves asking Git for it.
 * Cancelling the client's signal stops the command, unless `writes` says that it changes the
 * repository: stopped halfway, that could leave a lock file behind, so it runs to its end.
 */
export async function readGitWithInput(
  git: SimpleGit,
  args: string[],
  input: string | Uint8Array,
  options: { codes?: number[]; cwd?: string | undefined; writes?: boolean } = {}
) {
  const cwd = options.cwd ?? (await readDirectory(git));
  const settings = {
    input: typeof input === "string" ? Buffer.from(input) : input,
    ...(options.codes ? { codes: options.codes } : {})
  };
  const { stdout } = options.writes
    ? await start(gitProcessOf(git)?.gitPath ?? "git", args, cwd, gitEnvironment(), settings).done
    : await collect(git, args, cwd, gitEnvironment(), settings);
  return stdout.toString();
}

/**
 * `readGitWithInput` for output that must be read byte for byte, such as `cat-file --batch`.
 * It runs in `cwd` when the caller knows a folder of the repository already.
 */
export async function readBytesWithInput(
  git: SimpleGit,
  args: string[],
  input: string,
  cwd?: string
) {
  const folder = cwd ?? (await readDirectory(git));
  return (await collect(git, args, folder, gitEnvironment(), { input: Buffer.from(input) })).stdout;
}

/**
 * Run a read-only Git command in `cwd` that starts a program of the user's choosing, such as gpg
 * or ssh-keygen checking a signature, which may wait forever on a passphrase, a missing agent or
 * a key server. After `timeout` milliseconds the command and everything it started are stopped,
 * and the answer is `null`. Cancelling the client's abort signal stops them too, and rejects.
 * Git's own messages are in English, so that callers can recognise them.
 */
export async function readGitWithTimeout(
  git: SimpleGit,
  args: string[],
  cwd: string,
  timeout: number
): Promise<{ stdout: string; stderr: string } | null> {
  const { gitPath = "git", abort: signal } = gitProcessOf(git) ?? {};
  signal?.throwIfAborted();
  const env = { ...gitEnvironment(), LC_ALL: "C", LANGUAGE: "" };
  const { child, done } = start(gitPath, args, cwd, env, { stoppable: true });
  const { promise: stopped, resolve, reject } = Promise.withResolvers<null>();
  const timer = setTimeout(() => {
    killTree(child);
    resolve(null);
  }, timeout);
  const stop = () => {
    killTree(child);
    reject(signal?.reason ?? new Error("Aborted"));
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await Promise.race([done, stopped]);
    return result && { stdout: result.stdout.toString(), stderr: result.stderr };
  } finally {
    clearTimeout(timer);
    // A stopped process still settles later.
    done.catch(() => {});
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * Run a read-only Git command whose exit code is part of its answer, such as `merge-tree`, which
 * exits with 1 for a merge with conflicts. Any code outside `codes` rejects, as other failures do.
 * `options.cwd` comes from `readDirectory`; `options.env` replaces the whole environment.
 */
export async function readGitCode(
  git: SimpleGit,
  args: string[],
  codes: number[],
  options: { env?: NodeJS.ProcessEnv; cwd?: string } = {}
) {
  const cwd = options.cwd ?? (await readDirectory(git));
  const { stdout, code } = await collect(git, args, cwd, options.env ?? gitEnvironment(), {
    codes
  });
  return { stdout: stdout.toString(), code };
}

/** Git's exact output bytes, such as a patch of a file in any encoding, which a string would corrupt. */
export async function readGitBytes(git: SimpleGit, args: string[]): Promise<Buffer> {
  return (await collect(git, args, await topLevel(git), gitEnvironment())).stdout;
}

/**
 * The first `limit` NUL-terminated records a read-only Git command prints, as bytes, and whether
 * it printed more. Git is stopped as soon as one record too many arrives, so a command that would
 * print millions of them, such as `ls-tree -r` of a huge tree, costs no more than the records
 * kept. Cancelling the client's abort signal stops Git as well, and rejects.
 */
export async function readGitRecords(
  git: SimpleGit,
  args: string[],
  limit: number,
  options: { cwd?: string; input?: string } = {}
): Promise<{ records: Buffer[]; more: boolean }> {
  const { gitPath = "git", abort: signal } = gitProcessOf(git) ?? {};
  signal?.throwIfAborted();
  const cwd = options.cwd ?? (await readDirectory(git));
  const { child, done } = start(gitPath, args, cwd, gitEnvironment(), {
    stoppable: true,
    ...(options.input === undefined ? {} : { input: Buffer.from(options.input) })
  });
  const records: Buffer[] = [];
  let partial: Buffer[] = [];
  const { promise: cut, resolve, reject } = Promise.withResolvers<boolean>();
  const stop = () => {
    killTree(child);
    reject(signal?.reason ?? new Error("Aborted"));
  };
  child.stdout.on("data", (chunk: Buffer) => {
    let from = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, from)) {
      if (records.length === limit) {
        killTree(child);
        resolve(true);
        return;
      }
      records.push(Buffer.concat([...partial, chunk.subarray(from, end)]));
      partial = [];
      from = end + 1;
    }
    if (from < chunk.length) {
      partial.push(chunk.subarray(from));
    }
  });
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const more = await Promise.race([done.then(() => false), cut]);
    return { records, more };
  } finally {
    // A stopped process still settles later, as a failure.
    done.catch(() => {});
    signal?.removeEventListener("abort", stop);
  }
}

/** A blob's exact bytes, which a string result would corrupt for binary files. */
export async function readBlob(git: SimpleGit, blob: string): Promise<Buffer> {
  return readGitBytes(git, ["cat-file", "blob", blob]);
}

/**
 * Run Git with `input` on standard input and `env` as its environment, as when a patch is applied
 * to a private index that `GIT_INDEX_FILE` names.
 */
export async function runGitWithInput(
  git: SimpleGit,
  args: string[],
  input: Buffer,
  env: NodeJS.ProcessEnv
) {
  const binary = gitProcessOf(git)?.gitPath ?? "git";
  const { done } = start(binary, args, await topLevel(git), env, { input });
  return (await done).stdout.toString();
}
