import { expect, it, vi } from "vitest";

import { fetchRemote, pushBranch } from "@/backend/actions/remote";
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
