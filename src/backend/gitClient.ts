import { simpleGit } from "simple-git";
import type { SimpleGit } from "simple-git";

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
      // simple-git refuses or warns about these two unless they are named.
      allowConfig: [
        "log.showSignature",
        "log.showRoot",
        ...(setting === undefined ? [] : [setting])
      ],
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
      allowEnvironment: Object.keys(gitEnvironment()).filter((name) => /^GIT_/i.test(name)),
      ...(abort ? { abort } : {})
    })
  );
  // simple-git holds a command that printed nothing back for another 50 ms after it closed, in
  // case output is still to come. The end of standard output shows that none is, and an empty
  // chunk there counts as output. It must not go to standard error, where any chunk turns a
  // status other than zero into a failure.
  git.outputHandler((_command, stdout) => {
    stdout.once("end", () => stdout.emit("data", Buffer.alloc(0)));
  });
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
