import fs from "node:fs";
import path from "node:path";

import { expect, it, vi } from "vitest";

import { fetchRemote } from "@/backend/actions/remote";
import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { loadSyncPlan } from "@/backend/queries/workflows";

import {
  commitFile,
  isRunning,
  onWindows,
  readFile,
  run,
  sandbox,
  stalledOrigin,
  withoutPromptSetting
} from "@tests/backend/sandbox";

const box = sandbox();

it.each([
  [
    "fetch",
    (client: ReturnType<typeof createGit>) =>
      fetchRemote(client, { requestId: "", remote: "origin", prune: false })
  ],
  [
    "push",
    async (client: ReturnType<typeof createGit>) =>
      runRepositoryAction(client, {
        kind: "sync",
        operation: "push",
        plan: await loadSyncPlan(client, "main", "origin", "main"),
        setUpstream: false,
        force: false
      })
  ]
])(
  "stops a stalled %s without a terminal prompt",
  async (_name, start) => {
    const repo = box.repo();
    const origin = stalledOrigin(repo);
    await withoutPromptSetting(async () => {
      const controller = new AbortController();
      const outcome = start(createGit(repo, "git", controller.signal)).then(
        () => "finished",
        () => "stopped"
      );
      try {
        const ssh = await origin.connected();
        expect(ssh.prompt).toBe("0");
        const stoppedAt = Date.now();
        controller.abort();
        expect(await outcome).toBe("stopped");
        expect(Date.now() - stoppedAt).toBeLessThan(5000);
        expect(run(repo, "for-each-ref", "refs/remotes")).toBe("");
        // Windows shells report their own PIDs. Repository cleanup there checks for open handles.
        if (!onWindows) {
          await vi.waitFor(() => expect(isRunning(ssh.pid)).toBe(false));
        }
      } finally {
        controller.abort();
      }
    });
  },
  20_000
);

it("stops a stalled submodule update with every process it started", async () => {
  const repo = box.repo();
  const origin = stalledOrigin(repo);
  const recorded = run(repo, "rev-parse", "HEAD");
  const url = "ssh://git@stalled.invalid/lib.git";
  run(repo, "config", "--file", ".gitmodules", "submodule.lib.path", "lib");
  run(repo, "config", "--file", ".gitmodules", "submodule.lib.url", url);
  run(repo, "add", ".gitmodules");
  run(repo, "update-index", "--add", "--cacheinfo", `160000,${recorded},lib`);
  run(repo, "commit", "-m", "add a submodule");
  // The clone of a submodule does not read the settings of the repository around it.
  vi.stubEnv("GIT_SSH_COMMAND", run(repo, "config", "core.sshCommand"));
  const controller = new AbortController();
  try {
    const outcome = runRepositoryAction(createGit(repo, "git", controller.signal), {
      kind: "submodule",
      operation: "update",
      path: "lib",
      recorded
    }).then(
      () => "finished",
      () => "stopped"
    );
    const ssh = await origin.connected();
    controller.abort();
    expect(await outcome).toBe("stopped");
    if (!onWindows) {
      await vi.waitFor(() => expect(isRunning(ssh.pid)).toBe(false));
    }
    // The submodule is as it was, recorded and not cloned, so the update can run again. On
    // Windows Git is killed and leaves a clone without commits, which it would not go on with.
    expect(run(repo, "submodule", "status")).toBe(`-${recorded} lib`);
  } finally {
    controller.abort();
    vi.unstubAllEnvs();
  }
}, 20_000);

it.skipIf(onWindows)(
  "tidies up after a submodule update that was killed, and can repeat it",
  async () => {
    const [repo, lib, inner] = [box.repo(), box.repo(), box.repo()];
    const track = (parent: string, name: string, commit: string) => {
      run(parent, "config", "--file", ".gitmodules", `submodule.${name}.path`, name);
      run(
        parent,
        "config",
        "--file",
        ".gitmodules",
        `submodule.${name}.url`,
        `ssh://x.invalid/${name}`
      );
      run(parent, "add", ".gitmodules");
      run(parent, "update-index", "--add", "--cacheinfo", `160000,${commit},${name}`);
      run(parent, "commit", "-m", `add ${name}`);
      return run(parent, "rev-parse", "HEAD");
    };
    const recorded = track(lib, "inner", run(inner, "rev-parse", "HEAD"));
    track(repo, "lib", recorded);
    // Stands in for SSH: it serves the repositories here, but kills Git and all it has started
    // when asked for the one that `fatal` names.
    const fatal = path.join(repo, ".git", "fatal");
    const ssh = path.join(repo, ".git", "ssh");
    fs.writeFileSync(
      ssh,
      `#!/bin/sh
case "$*" in *"/$(cat '${fatal}')'"*) kill -KILL 0 ;; esac
case "$*" in
  *"/lib'"*) exec git upload-pack '${lib}' ;;
  *) exec git upload-pack '${inner}' ;;
esac
`,
      { mode: 0o755 }
    );
    vi.stubEnv("GIT_SSH", ssh);
    vi.stubEnv("GIT_SSH_VARIANT", "simple");
    // Only a command that can be stopped has a process group of its own to kill.
    const update = () =>
      runRepositoryAction(createGit(repo, "git", new AbortController().signal), {
        kind: "submodule",
        operation: "update",
        path: "lib",
        recorded
      });
    const status = () => run(repo, "submodule", "status", "--recursive").replaceAll(/ \(.*\)/g, "");
    try {
      fs.writeFileSync(fatal, "lib");
      await expect(update()).rejects.toThrow();
      expect(status()).toBe(`-${recorded} lib`);

      fs.writeFileSync(fatal, "inner");
      await expect(update()).rejects.toThrow();
      const [first = "", second] = status().split("\n");
      expect(first.trim()).toBe(`${recorded} lib`);
      expect(second).toBe(`-${run(inner, "rev-parse", "HEAD")} lib/inner`);

      fs.writeFileSync(fatal, "nothing");
      await update();
      expect(status()).not.toMatch(/^[-+]/m);
    } finally {
      vi.unstubAllEnvs();
    }
  },
  30_000
);

it.skipIf(onWindows).each(["stopped", "killed"])(
  "checks out every file of a submodule whose checkout was %s",
  async (how) => {
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "protocol.file.allow");
    vi.stubEnv("GIT_CONFIG_VALUE_0", "always");
    const [repo, source] = [box.repo(), box.repo()];
    // Once Git compares its text, it counts this file as changed even as Git itself wrote it.
    commitFile(source, "crlf", "one\r\ntwo\r\n");
    commitFile(source, ".gitattributes", "slow filter=slow\ncrlf text eol=crlf\n");
    commitFile(source, "slow", "slow");
    run(repo, "submodule", "add", source, "lib");
    run(repo, "commit", "-m", "add lib");
    const recorded = run(repo, "rev-parse", ":lib");
    const lib = path.join(repo, "lib");
    run(lib, "branch", "mine");
    // The checkout waits at the slow file for as long as the marker is there.
    const marker = path.join(repo, ".git", "checking-out");
    const wait = how === "killed" ? "kill -KILL 0" : "exec sleep 30";
    run(
      lib,
      "config",
      "filter.slow.smudge",
      `if test -e '${marker}'; then echo in > '${marker}'; ${wait}; fi; cat`
    );
    run(repo, "submodule", "deinit", "-f", "lib");
    const update = (signal: AbortSignal) =>
      runRepositoryAction(createGit(repo, "git", signal), {
        kind: "submodule",
        operation: "initialize",
        path: "lib",
        recorded
      });
    const controller = new AbortController();
    try {
      fs.writeFileSync(marker, "");
      const outcome = update(controller.signal).then(
        () => "finished",
        () => how
      );
      await vi.waitFor(() => expect(fs.readFileSync(marker, "utf8")).toBe("in\n"), 10_000);
      if (how === "stopped") {
        controller.abort();
      }
      expect(await outcome).toBe(how);
      expect(run(repo, "submodule", "status")).toBe(`-${recorded} lib`);
      expect(readFile(lib, "crlf")).toBe("one\r\ntwo\r\n");

      fs.rmSync(marker);
      // A stop while Git writes a file leaves it cut short.
      fs.writeFileSync(path.join(lib, "slow"), "sl");
      await update(new AbortController().signal);
      expect(run(lib, "rev-parse", "HEAD")).toBe(recorded);
      expect(readFile(lib, "slow")).toBe("slow");
      expect(readFile(lib, "crlf")).toBe("one\r\ntwo\r\n");
      expect(run(lib, "status", "--porcelain", "--", ".", ":!crlf")).toBe("");
      // The Git directory from before the update was not cloned again.
      expect(run(lib, "rev-parse", "mine")).toBe(recorded);
    } finally {
      controller.abort();
      vi.unstubAllEnvs();
    }
  },
  30_000
);
