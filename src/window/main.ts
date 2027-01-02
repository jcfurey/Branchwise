import { existsSync, statSync } from "node:fs";
import path from "node:path";
import { inspect, parseArgs } from "node:util";

import * as l10n from "@vscode/l10n";

import { createGit } from "@/backend/gitClient";
import { createRepoManager } from "@/backend/repoManager";
import { workTreeRoot } from "@/backend/utils/git";
import { chooseLanguage } from "@/window/language";
import { serveWindowPage, windowHtml, type WindowRequest } from "@/window/page";
import { openAddress } from "@/window/programs";
import { createSavedState, stateFolder } from "@/window/saved-state";
import { startWindowServer } from "@/window/server";
import { createZed, findZed } from "@/window/zed";

const USAGE = `Usage: branchwise [options] [folder]

Shows the Git graph of the repositories in a folder, or the current one, in a browser window.
The window only shows: it changes nothing in a repository. Files and diffs open in Zed.

Options:
  --show <revision>  Open the details of this commit, branch or tag
  --git <path>       The Git to run (default: git)
  --zed <path>       The command-line tool of Zed (default: found on the PATH)
  --no-open          Print the window's address instead of opening it
  --help             Show this help
`;

/** How long the program stays without a page, so that one can be loaded again. */
const LINGER_MS = 60_000;

/** Where the checkout is that this file was built in: it is in window/out/. */
const ROOT = path.resolve(__dirname, "../..");

function print(text: string, stream: NodeJS.WriteStream = process.stdout) {
  stream.write(`${text}\n`);
}

const report = (message: string, error?: unknown) =>
  print(error === undefined ? message : `${message} ${inspect(error)}`, process.stderr);

/** A reason to stop that the user can do something about. */
class UsageError extends Error {}

function readArguments() {
  try {
    return parseArgs({
      allowPositionals: true,
      allowNegative: true,
      options: {
        show: { type: "string" },
        git: { type: "string", default: "git" },
        zed: { type: "string" },
        open: { type: "boolean", default: true },
        help: { type: "boolean", default: false }
      }
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

/** The commit that `revision` names in the repository holding `folder`. */
async function findCommit(folder: string, gitPath: string, revision: string) {
  const repo = await workTreeRoot(folder, gitPath).catch(() => null);
  if (repo === null) {
    throw new UsageError(`Not in a Git repository: ${folder}`);
  }
  // A name that looks like an option stays a name.
  const args = ["rev-parse", "--verify", "--end-of-options", `${revision}^{commit}`];
  const hash = await createGit(repo, gitPath)
    .raw(args)
    .then(
      (output) => output.trim(),
      () => ""
    );
  if (!/^[0-9a-f]{40,64}$/.test(hash)) {
    throw new UsageError(`No such commit, branch or tag: ${revision}`);
  }
  return { repo, hash };
}

async function main() {
  const { values, positionals } = readArguments();
  if (values.help) {
    process.stdout.write(USAGE);
    return;
  }
  if (positionals.length > 1) {
    throw new UsageError("Name one folder.");
  }
  const folder = path.resolve(positionals[0] ?? ".");
  if (!existsSync(folder) || !statSync(folder).isDirectory()) {
    throw new UsageError(`No such folder: ${folder}`);
  }
  const files = {
    "web.min.js": { path: path.join(ROOT, "out/web.min.js"), type: "text/javascript" },
    "web.min.css": { path: path.join(ROOT, "out/web.min.css"), type: "text/css" }
  };
  const gitPath = values.git;
  const request: WindowRequest = {
    folder,
    commit: values.show === undefined ? null : await findCommit(folder, gitPath, values.show)
  };

  const state = stateFolder();
  const repoManager = createRepoManager(createSavedState(state));
  const zed = createZed({
    command: values.zed ?? findZed(),
    folder: path.join(state, "opened")
  });
  const log = { debug() {}, warn: report, error: report };
  let language = "en";
  let ending: ReturnType<typeof setTimeout> | undefined;
  const stopSoon = () => {
    ending = setTimeout(() => process.exit(0), LINGER_MS);
  };
  const server = await startWindowServer({
    files,
    shell(languages) {
      const chosen = chooseLanguage(languages, path.join(ROOT, "l10n"));
      language = chosen.language;
      if (chosen.bundle === null) {
        l10n.config({ contents: {} });
      } else {
        l10n.config({ fsPath: chosen.bundle });
      }
      return windowHtml(language);
    },
    connect: (channel) =>
      serveWindowPage(channel, { request, gitPath, language, repoManager, zed, log }),
    onPages(open) {
      clearTimeout(ending);
      if (open === 0) {
        stopSoon();
      }
    }
  });
  stopSoon();
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    process.on(signal, () => process.exit(0));
  }

  if (values.open) {
    await openAddress(server.url).catch(() => {
      print(`Open this address in a browser: ${server.url}`);
    });
  } else {
    print(server.url);
  }
}

main().catch((error: unknown) => {
  print(
    error instanceof UsageError ? `branchwise: ${error.message}` : inspect(error),
    process.stderr
  );
  process.exit(1);
});
