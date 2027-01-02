import { beforeEach, expect, it, vi } from "vitest";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";
import { hostPage } from "@tests/extension/host-page";

const host = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn() }));

vi.mock("vscode", () => ({
  l10n: {
    t: (message: string, ...values: string[]) =>
      values.reduce((sentence, value, index) => sentence.replace(`{${index}}`, value), message)
  },
  window: { showInformationMessage: host.info, showErrorMessage: host.error }
}));
vi.mock("@/extension/watchers/git-repo.watcher");

const repo = freshRepo((created) => git(["branch", "topic"], created));

beforeEach(() => {
  host.info.mockReset();
});

const branches = () =>
  gitOutput(["for-each-ref", "--format=%(refname:short)", "refs/heads/"], repo());
const deleteTopic = { kind: "deleteBranch", branchName: "topic", forceDelete: false } as const;

// Undo runs after the notification is answered. Wait for its completion signal,
// since the real Git processes can take longer than the default polling timeout.
function undoPage() {
  const refresh = Promise.withResolvers<void>();
  const page = hostPage({
    onPost: (message) => {
      if (message.kind === "rpc.notify" && message.name === "view.refresh") {
        refresh.resolve();
      }
    }
  });
  return { ...page, refreshed: refresh.promise };
}

it("offers Undo once a destructive action is done, and puts the branch back when chosen", async () => {
  host.info.mockResolvedValue("Undo");
  const page = undoPage();
  expect(await page.act(repo(), deleteTopic)).toBeNull();
  await page.refreshed;
  expect(page.notified("view.refresh")).toHaveLength(1);

  expect(host.info).toHaveBeenCalledWith(
    "Deletion of Branch topic is done. The Safety Net kept what it replaced, so it can be undone.",
    "Undo"
  );
  expect(branches()).toBe("main\ntopic");
  expect(host.error).not.toHaveBeenCalled();
});

it("leaves the action done when Undo is not chosen, and reports an Undo that is refused", async () => {
  const choice = Promise.withResolvers<string | undefined>();
  host.info.mockReturnValue(choice.promise);
  const page = undoPage();
  await page.act(repo(), deleteTopic);
  expect(branches()).toBe("main");

  // A branch of the same name, made meanwhile, must not be replaced.
  git(["branch", "topic"], repo());
  choice.resolve("Undo");
  await page.refreshed;
  expect(host.error).toHaveBeenCalledOnce();
  expect(host.error.mock.calls[0]![0]).toMatch(/topic changed after the Deletion of Branch topic/);
  expect(page.notified("view.refresh")).toHaveLength(1);
  expect(branches()).toBe("main\ntopic");
});

it("offers nothing for an action that is not destructive", async () => {
  const commitHash = gitOutput(["rev-parse", "HEAD"], repo());
  expect(
    await hostPage().act(repo(), { kind: "createBranch", branchName: "other", commitHash })
  ).toBeNull();
  expect(host.info).not.toHaveBeenCalled();
});
