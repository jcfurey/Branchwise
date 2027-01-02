import { statSync } from "node:fs";

import * as l10n from "@vscode/l10n";

import { failureOf, gitEnvironment, runProcess } from "@/backend/utils/gitProcess";

/** Git in one folder. Everything the backend runs goes through one of these. */
export type GitClient = {
  /** The folder the client was made for, which commands can run in without asking for a top level. */
  readonly folder: string;
  readonly gitPath: string;
  /** Stops whatever runs for this client when it fires. */
  readonly signal: AbortSignal | undefined;
  /**
   * Run a Git command in `folder` and return what it prints, untrimmed. A command that fails
   * without a word on standard error is an answer as well, usually an empty one: that is how
   * Git says that a setting is not there, or that two files differ.
   */
  raw(args: string[]): Promise<string>;
};

/** How many processes `raw` runs at once for one client, as some callers ask for a long list. */
const MOST_AT_ONCE = 6;

/** Programs for a terminal, which `raw` keeps from Git: nobody could use or leave them. */
const TERMINAL_VARIABLES = new Set(["EDITOR", "VISUAL", "PAGER"]);

function rawEnvironment() {
  return Object.fromEntries(
    Object.entries(gitEnvironment()).filter(([name]) => !TERMINAL_VARIABLES.has(name.toUpperCase()))
  );
}

function isFolder(path: string) {
  return statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;
}

/**
 * A client for the folder `repoPath`. Throws at once when the folder does not exist. `signal`
 * cancels everything the client runs.
 */
export function createGit(repoPath: string, gitPath: string, signal?: AbortSignal): GitClient {
  if (!isFolder(repoPath)) {
    throw new Error(l10n.t("The folder {0} does not exist.", repoPath));
  }
  let running = 0;
  const queue: (() => void)[] = [];
  return {
    folder: repoPath,
    gitPath,
    signal,
    async raw(args) {
      if (running < MOST_AT_ONCE) {
        running++;
      } else {
        // The command that ends hands its place to this one.
        await new Promise<void>((resolve) => queue.push(resolve));
      }
      try {
        const env = rawEnvironment();
        const result = await runProcess({ gitPath, args, cwd: repoPath, env, signal });
        if (result.code !== 0 && result.stderr !== "") {
          throw failureOf(args, result);
        }
        return result.stdout.toString();
      } finally {
        const next = queue.shift();
        if (next === undefined) {
          running--;
        } else {
          next();
        }
      }
    }
  };
}
