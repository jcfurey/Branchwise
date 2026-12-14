import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";

/**
 * Settings pinned for every backend Git process, whatever the user configured, because the
 * parsers expect them: UTF-8 logs, no signature checks, no colour codes, and every untracked file.
 */
export const PARSED_OUTPUT_CONFIG: string[] = [
  "log.showSignature=false",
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

type GitProcess = { gitPath: string; abort?: AbortSignal };

// Clients are made per request, so the table must not keep them alive.
const processes = new WeakMap<SimpleGit, GitProcess>();

/**
 * The executable and abort signal a client was made with, so that processes started outside
 * simple-git can match it. Undefined for clients that `createGit` did not make.
 */
export function gitProcessOf(git: SimpleGit): GitProcess | undefined {
  return processes.get(git);
}

const folders = new WeakMap<SimpleGit, string>();

/**
 * The folder a client was made for, where processes started outside simple-git can run without
 * first asking Git for the top level. Undefined for clients that `createGit` did not make.
 */
export function gitFolderOf(git: SimpleGit): string | undefined {
  return folders.get(git);
}

/**
 * simple-git refuses executable paths with spaces or parentheses unless told to accept them, and
 * then warns about them on the console. Such paths are legitimate here, and nobody reads the
 * warning, so it is dropped while the client is constructed.
 */
function withoutConsoleWarnings<T>(create: () => T): T {
  // eslint-disable-next-line no-console
  const warn = console.warn;
  // eslint-disable-next-line no-console
  console.warn = () => {};
  try {
    return create();
  } finally {
    // eslint-disable-next-line no-console
    console.warn = warn;
  }
}

/**
 * A client for the folder `repoPath`, starting each process with `PARSED_OUTPUT_ARGS`. Throws
 * at once when the folder does not exist. `abort` cancels everything the client runs.
 */
export function createGit(repoPath: string, gitPath: string, abort?: AbortSignal): SimpleGit {
  return makeClient(repoPath, gitPath, abort);
}

function makeClient(repoPath: string, gitPath: string, abort?: AbortSignal, setting?: string) {
  const git = withoutConsoleWarnings(() =>
    simpleGit({
      baseDir: repoPath,
      // simple-git adds its `-c` settings to the command, then puts this second entry first.
      binary: [gitPath, "--no-optional-locks"],
      config: [...PARSED_OUTPUT_CONFIG],
      // Keep log output parseable even when the user enables signature verification.
      allowConfig: setting === undefined ? ["log.showSignature"] : ["log.showSignature", setting],
      maxConcurrentProcesses: 6,
      // Finished means Git's output has closed. simple-git's default also counts a process as
      // finished 50 ms after it exits, which on a busy machine cut a large output short, such
      // as a log or ref list still in the pipe, without any error.
      completion: { onClose: true, onExit: false },
      unsafe: { allowUnsafeCustomBinary: true },
      // simple-git drops every `GIT_` variable from a process's environment unless it is named
      // here. They are the user's own settings: a configuration file or `safe.directory` given
      // that way, as containers do, must count for these commands as it does in a terminal and
      // for the commands started with `runGit`, or the same repository is trusted by one and
      // refused by the other. An editor or a pager named there stays out.
      allowEnvironment: Object.keys(process.env).filter((name) => /^GIT_/i.test(name)),
      ...(abort ? { abort } : {})
    })
  );
  processes.set(git, abort ? { gitPath, abort } : { gitPath });
  folders.set(git, repoPath);
  return git;
}

type ConfigWrite =
  | [operation: "--remove-section" | "--unset-all", key: string]
  | [operation: "--add" | "--replace-all", key: string, value: string];

/**
 * simple-git checks config writes against a list fixed at client creation. Grant
 * only this command its exact branch section, branch setting or remote URL/default.
 * A literal '*' would be a pattern, so leave that and third-party clients under
 * their existing checks.
 */
export function writeLocalConfig(git: SimpleGit, ...args: ConfigWrite) {
  const folder = gitFolderOf(git);
  const process = gitProcessOf(git);
  const key = args[1];
  const known = /^(?:branch\..+|remote\.(?:pushdefault|.+\.(?:url|pushurl)))$/i.test(key);
  const writer =
    folder !== undefined && process !== undefined && known && !key.includes("*")
      ? makeClient(folder, process.gitPath, process.abort, key)
      : git;
  return writer.raw(["config", "--local", ...args]);
}

/** Holds a client and replaces it when the folder or the executable changes. */
export function gitClientFactory(
  repoPath: string,
  gitPath: string,
  abort?: AbortSignal
): {
  getInstance: () => SimpleGit;
  setRepo(newRepoPath: string): void;
  setGitPath(newGitPath: string): void;
} {
  let folder = repoPath;
  let executable = gitPath;
  let client = createGit(folder, executable, abort);
  return {
    getInstance: () => client,
    setRepo(newRepoPath) {
      folder = newRepoPath;
      client = createGit(folder, executable, abort);
    },
    setGitPath(newGitPath) {
      executable = newGitPath;
      client = createGit(folder, executable, abort);
    }
  };
}
