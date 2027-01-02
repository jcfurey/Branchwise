import type { GitClient } from "@/backend/gitClient";
import { failureOf, gitEnvironment, type GitResult, runProcess } from "@/backend/utils/gitProcess";

const topLevels = new WeakMap<GitClient, Promise<string>>();

/**
 * The work tree's top level. A client is made for one request in one folder, so it asks Git once
 * and remembers the answer; a failure, as from a cancelled request, is not remembered.
 */
function topLevel(git: GitClient): Promise<string> {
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
export async function readDirectory(git: GitClient) {
  return topLevel(git).catch(async () =>
    (await git.raw(["rev-parse", "--absolute-git-dir"])).replace(/\n$/, "")
  );
}

type RunOptions = {
  /** The folder to run in, when the caller knows it, which saves asking Git for it. */
  cwd?: string | undefined;
  /** The whole environment, in place of `gitEnvironment()`. */
  env?: NodeJS.ProcessEnv | undefined;
  input?: string | Uint8Array | undefined;
  /** The exit statuses that count as an answer, for a command that answers with one. */
  codes?: number[] | undefined;
  /** The command changes nothing, so what it printed before it failed is no reason. */
  reads?: boolean;
  /**
   * The command changes the repository in one step and runs to its end even when the client is
   * cancelled: stopped halfway, it could leave a lock file behind.
   */
  writes?: boolean;
};

/** Run Git and fail on any exit status but those in `codes`. */
async function run(git: GitClient, args: string[], options: RunOptions): Promise<GitResult> {
  const result = await runProcess({
    gitPath: git.gitPath,
    args,
    cwd: options.cwd ?? (await topLevel(git)),
    env: options.env,
    input: options.input,
    signal: options.writes ? undefined : git.signal
  });
  if (!(options.codes ?? [0]).includes(result.code)) {
    throw failureOf(args, result, options.reads);
  }
  return result;
}

/**
 * Run Git at the top level of the work tree with exact exit-code handling, for commands with
 * editors or stdout-only failures, and for network commands. Cancelling the client's signal
 * stops the process and those it started.
 */
export async function runGit(
  git: GitClient,
  args: string[],
  options: Pick<RunOptions, "env" | "input"> = {}
) {
  return (await run(git, args, options)).stdout.toString();
}

/** Run a read-only Git command in the client's own folder, and return what it prints. */
export async function readGit(git: GitClient, args: string[], input?: string) {
  return (await run(git, args, { cwd: git.folder, input, reads: true })).stdout.toString();
}

/** Store `content` byte for byte as a Git blob, without filters, and return its object ID. */
export async function writeBlob(git: GitClient, content: Buffer) {
  const args = ["hash-object", "-w", "--no-filters", "--stdin"];
  return (await run(git, args, { input: content, writes: true })).stdout.toString().trim();
}

/**
 * Run a Git command that takes its revisions or instructions on standard input (`--stdin`), such
 * as `rev-list` or `update-ref`. Any number of them fits there, where the command line is limited
 * to 32,767 characters on Windows. Bytes go in unchanged, such as a file's text in its own encoding.
 */
export async function readGitWithInput(
  git: GitClient,
  args: string[],
  input: string | Uint8Array,
  options: Pick<RunOptions, "codes" | "cwd" | "writes"> = {}
) {
  const cwd = options.cwd ?? (await readDirectory(git));
  return (await run(git, args, { ...options, cwd, input })).stdout.toString();
}

/**
 * `readGitWithInput` for output that must be read byte for byte, such as `cat-file --batch`.
 * It runs in `cwd` when the caller knows a folder of the repository already.
 */
export async function readBytesWithInput(
  git: GitClient,
  args: string[],
  input: string,
  cwd?: string
) {
  return (await run(git, args, { cwd: cwd ?? (await readDirectory(git)), input })).stdout;
}

/**
 * Run a read-only Git command in `cwd` that starts a program of the user's choosing, such as gpg
 * or ssh-keygen checking a signature, which may wait forever on a passphrase, a missing agent or
 * a key server. After `timeout` milliseconds the command and everything it started are stopped,
 * and the answer is `null`. Cancelling the client's signal stops them too, and rejects. Git's own
 * messages are in English, so that callers can recognise them.
 */
export async function readGitWithTimeout(
  git: GitClient,
  args: string[],
  cwd: string,
  timeout: number
): Promise<{ stdout: string; stderr: string } | null> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), timeout);
  const signal = git.signal ? AbortSignal.any([git.signal, late.signal]) : late.signal;
  const env = { ...gitEnvironment(), LC_ALL: "C", LANGUAGE: "" };
  try {
    const { stdout, stderr } = await run({ ...git, signal }, args, { cwd, env });
    return { stdout: stdout.toString(), stderr };
  } catch (error) {
    if (late.signal.aborted && git.signal?.aborted !== true) {
      return null;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Run a read-only Git command whose exit code is part of its answer, such as `merge-tree`, which
 * exits with 1 for a merge with conflicts. Any code outside `codes` rejects, as other failures do.
 */
export async function readGitCode(
  git: GitClient,
  args: string[],
  codes: number[],
  options: Pick<RunOptions, "cwd" | "env"> = {}
) {
  const cwd = options.cwd ?? (await readDirectory(git));
  const { stdout, code } = await run(git, args, { ...options, cwd, codes });
  return { stdout: stdout.toString(), code };
}

/** Git's exact output bytes, such as a patch of a file in any encoding, which a string would corrupt. */
export async function readGitBytes(git: GitClient, args: string[], cwd?: string): Promise<Buffer> {
  return (await run(git, args, { cwd })).stdout;
}

/**
 * The first `limit` NUL-terminated records a read-only Git command prints, as bytes, and whether
 * it printed more. Git is stopped as soon as one record too many arrives, so a command that would
 * print millions of them, such as `ls-tree -r` of a huge tree, costs no more than the records
 * kept. Cancelling the client's signal stops Git as well, and rejects.
 */
export async function readGitRecords(
  git: GitClient,
  args: string[],
  limit: number,
  options: Pick<RunOptions, "cwd" | "input"> = {}
): Promise<{ records: Buffer[]; more: boolean }> {
  const cwd = options.cwd ?? (await readDirectory(git));
  const records: Buffer[] = [];
  let partial: Buffer[] = [];
  const enough = new AbortController();
  const { promise: cut, resolve } = Promise.withResolvers<null>();
  const onOutput = (chunk: Buffer) => {
    if (enough.signal.aborted) {
      return;
    }
    let from = 0;
    for (let end = chunk.indexOf(0); end !== -1; end = chunk.indexOf(0, from)) {
      if (records.length === limit) {
        enough.abort();
        resolve(null);
        return;
      }
      records.push(Buffer.concat([...partial, chunk.subarray(from, end)]));
      partial = [];
      from = end + 1;
    }
    if (from < chunk.length) {
      partial.push(chunk.subarray(from));
    }
  };
  const signal = git.signal ? AbortSignal.any([git.signal, enough.signal]) : enough.signal;
  const ended = runProcess({
    gitPath: git.gitPath,
    args,
    cwd,
    input: options.input,
    signal,
    onOutput
  });
  // Nobody waits for the end of a command that was cut short.
  ended.catch(() => {});
  const result = await Promise.race([cut, ended]);
  if (result !== null && result.code !== 0) {
    throw failureOf(args, result);
  }
  return { records, more: result === null };
}

/** A blob's exact bytes, which a string result would corrupt for binary files. */
export async function readBlob(git: GitClient, blob: string): Promise<Buffer> {
  return readGitBytes(git, ["cat-file", "blob", blob]);
}

/**
 * Run Git with `input` on standard input and `env` as its environment, as when a patch is applied
 * to a private index that `GIT_INDEX_FILE` names.
 */
export async function runGitWithInput(
  git: GitClient,
  args: string[],
  input: Buffer,
  env: NodeJS.ProcessEnv
) {
  return (await run(git, args, { env, input, writes: true })).stdout.toString();
}
