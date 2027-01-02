import { type ChildProcess, execFile, spawn } from "node:child_process";

/**
 * Settings pinned for every backend Git process, whatever the user configured, because the
 * queries and their parsers expect them: UTF-8 logs, no signature checks, the changes of a first
 * commit, renames followed only where a command asks for it, no colour codes, and every
 * untracked file.
 */
export const PARSED_OUTPUT_CONFIG: string[] = [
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
];

/**
 * The arguments every backend Git process starts with. Reads must not refresh the index as a side
 * effect, so optional locks are off.
 */
export const PARSED_OUTPUT_ARGS: string[] = [
  "--no-optional-locks",
  ...PARSED_OUTPUT_CONFIG.flatMap((setting) => ["-c", setting])
];

/** What Git tells the hooks and editors of one running command, and of no other. */
const COMMAND_VARIABLES = [
  "GIT_INDEX_FILE",
  "GIT_PREFIX",
  "GIT_AUTHOR_DATE",
  "GIT_REFLOG_ACTION",
  "GIT_CHERRY_PICK_HELP"
];

/** What `git commit` sets for its editor besides, and a person may set for themselves. */
const COMMIT_VARIABLES = ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_DATE"];

/** What any Git command may set for its editor, and a person may set for themselves. */
const REPOSITORY_VARIABLES = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_CONFIG_PARAMETERS"
];

/**
 * The environment for Git's processes: this process's own, without what a Git command told it
 * about itself. With `code --wait` as Git's editor and no window open, that command starts VS
 * Code, which then keeps those variables until it quits. Passed on, they would point every
 * later command at the first one's index and repository, and give each commit its author and date.
 *
 * An identity, a repository or a work tree can also be set there on purpose, as development
 * containers do. The first is left out only where the index of a running commit is named too,
 * and the others only where Git says where its own programs are, as it does for what it starts.
 */
export function gitEnvironment(): NodeJS.ProcessEnv {
  // Windows compares the names of variables without regard to case.
  const present = new Set(Object.keys(process.env).map((name) => name.toUpperCase()));
  const committing = present.has("GIT_INDEX_FILE");
  const startedByGit = committing || present.has("GIT_EXEC_PATH");
  const left = new Set([
    ...COMMAND_VARIABLES,
    ...(committing ? COMMIT_VARIABLES : []),
    ...(startedByGit ? REPOSITORY_VARIABLES : [])
  ]);
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !left.has(name.toUpperCase()))
  );
}

/** How a Git command ended. */
export type GitResult = { stdout: Buffer; stderr: string; code: number };

/** A Git command to start, and what else decides how it runs. */
export type GitCommand = {
  gitPath: string;
  args: string[];
  cwd: string;
  /** The whole environment: `gitEnvironment()` unless it is given. */
  env?: NodeJS.ProcessEnv | undefined;
  /** What the command reads from its standard input. */
  input?: string | Uint8Array | undefined;
  /** Stops the command, with every process it started, when it fires. */
  signal?: AbortSignal | undefined;
  /** Receives the output as it arrives, which is not collected then. */
  onOutput?: (chunk: Buffer) => void;
};

/** How long a stopped command may take to be gone before it is no longer waited for. */
const GONE_WITHIN_MS = 5000;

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

/**
 * Run one Git command, and resolve with how it ended once its output has closed. Git never
 * prompts on a terminal, which nobody can answer here; it fails instead. Rejects when Git cannot
 * be started, and with the signal's reason once that stopped it. The command is gone by then, so
 * that the caller can tidy up after it, unless that takes longer than `GONE_WITHIN_MS`.
 */
export async function runProcess(command: GitCommand): Promise<GitResult> {
  const { gitPath, args, cwd, env = gitEnvironment(), input, signal, onOutput } = command;
  signal?.throwIfAborted();
  const child = spawn(gitPath, [...PARSED_OUTPUT_ARGS, ...args], {
    cwd,
    env: { ...env, GIT_TERMINAL_PROMPT: "0" },
    windowsHide: true,
    // A process group of its own, so that stopping Git also stops the SSH or credential helper
    // it runs.
    detached: signal !== undefined && process.platform !== "win32"
  });
  const { promise, resolve, reject } = Promise.withResolvers<GitResult>();
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  child.stdout.on("data", onOutput ?? ((chunk: Buffer) => stdout.push(chunk)));
  child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
  child.on("error", reject);
  // Not when the process exits: the end of a large output can still be in the pipe then.
  child.on("close", (code) => {
    resolve({
      stdout: Buffer.concat(stdout),
      stderr: Buffer.concat(stderr).toString(),
      code: code ?? -1
    });
  });
  // A Git that ends before it has read all its input fails the write. Its exit status and
  // output already say how the command went; without a listener the failed write would be
  // raised as an uncaught exception instead, outside every request.
  child.stdin.on("error", () => {});
  child.stdin.end(input);

  let overdue: NodeJS.Timeout | undefined;
  const stop = () => {
    killTree(child);
    overdue = setTimeout(() => reject(signal!.reason), GONE_WITHIN_MS);
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const result = await promise;
    if (result.code !== 0) {
      // A stopped command fails without a reason of its own.
      signal?.throwIfAborted();
    }
    return result;
  } finally {
    clearTimeout(overdue);
    signal?.removeEventListener("abort", stop);
  }
}

/**
 * The error for a command that failed. It may have said why on either stream. One that only
 * `reads` has said it on standard error; what it printed before failing is half an answer.
 */
export function failureOf(args: string[], { stdout, stderr, code }: GitResult, reads = false) {
  const said = [reads ? "" : stdout.toString(), stderr].filter(Boolean).join("\n");
  return new Error(said || `git ${args[0] ?? ""} exited with ${code}`);
}
