import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createGit, type GitClient } from "@/backend/gitClient";
import {
  readBytesWithInput,
  readGitBytes,
  readGitCode,
  readGitWithInput
} from "@/backend/utils/runGit";

import { makeRepo } from "@tests/backend/helpers";
import { onWindows } from "@tests/backend/sandbox";

let repo = "";
let failures: unknown[] = [];
const record = (error: unknown) => failures.push(error);

beforeEach(() => {
  repo = makeRepo();
  failures = [];
  process.on("uncaughtException", record);
});
afterEach(() => {
  process.off("uncaughtException", record);
  fs.rmSync(repo, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

it("survives a Git that ends without reading what it was sent", async () => {
  // Far more than a pipe holds, to a command that reads nothing: the write fails once Git has
  // gone. With nothing listening for that, Node raises it as an uncaught exception, which in
  // the extension host belongs to nobody's request.
  const unread = "x".repeat(8 * 1024 * 1024);

  expect(await readGitWithInput(createGit(repo, "git"), ["--version"], unread)).toMatch(
    /^git version /
  );
  // The failed write is reported after the process has closed.
  await new Promise((resolve) => setTimeout(resolve, 200));

  expect(failures).toEqual([]);
});

describe.skipIf(onWindows)("cancelling the client's signal", () => {
  /**
   * A Git command that reads its input and then goes on for `seconds`. Its `state` tells how
   * far it came: `started`, then `done`, or `stopped` a little after it was told to stop.
   */
  function slowCommand(seconds: number) {
    const file = path.join(repo, ".git", "slow");
    const script = [
      `trap 'sleep 0.2; echo stopped > "${file}"; exit 1' TERM`,
      "cat > /dev/null",
      // Written by the program that goes on, so that it is there to be stopped by then.
      `sh -c 'echo started > "${file}"; exec sleep ${seconds}' & wait`,
      `echo done > "${file}"`
    ];
    execFileSync("git", ["config", "alias.slow", `!${script.join("; ")}`], { cwd: repo });
    const state = () => (fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : "");
    return {
      state,
      started: () =>
        vi.waitFor(() => expect(state()).toBe("started"), { timeout: 10_000, interval: 20 })
    };
  }

  const readers: [string, (git: GitClient) => Promise<unknown>][] = [
    ["a command with text on standard input", (git) => readGitWithInput(git, ["slow"], "text")],
    ["a command with bytes to read", (git) => readBytesWithInput(git, ["slow"], "text")],
    ["a command that answers with its status", (git) => readGitCode(git, ["slow"], [0, 1])],
    ["a command read byte for byte", (git) => readGitBytes(git, ["slow"])]
  ];
  it.each(readers)("stops %s, and waits until it is gone", async (_, read) => {
    const slow = slowCommand(30);
    const controller = new AbortController();
    const reason = new Error("replaced by a newer request");
    const answer = read(createGit(repo, "git", controller.signal)).catch((error: unknown) => error);
    await slow.started();
    controller.abort(reason);
    expect(await answer).toBe(reason);
    expect(slow.state()).toBe("stopped");
  });

  it("lets a command that writes run to its end", async () => {
    const slow = slowCommand(0.5);
    const controller = new AbortController();
    const git = createGit(repo, "git", controller.signal);
    const written = readGitWithInput(git, ["slow"], "text", { writes: true });
    await slow.started();
    controller.abort();
    await written;
    expect(slow.state()).toBe("done");
  });
});
