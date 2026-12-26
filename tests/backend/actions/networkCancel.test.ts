import { expect, it, vi } from "vitest";

import { fetchRemote, pushBranch } from "@/backend/actions/remote";
import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";

import {
  isRunning,
  onWindows,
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
    (client: ReturnType<typeof createGit>) =>
      pushBranch(client, {
        requestId: "",
        branchName: "main",
        remote: "origin",
        remoteBranch: "main",
        setUpstream: false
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
    // The submodule is as it was, recorded and not cloned, so the update can run again.
    expect(run(repo, "submodule", "status")).toBe(`-${recorded} lib`);
  } finally {
    controller.abort();
    vi.unstubAllEnvs();
  }
}, 20_000);
