import { beforeEach, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import type { FileRestorePlan, RepositoryAction, RestoreBackup } from "@/backend/types";

import { hostPage } from "@tests/extension/host-page";

const host = vi.hoisted(() => ({
  documents: [] as { isDirty: boolean; uri: { scheme: string; fsPath: string } }[],
  info: vi.fn(),
  error: vi.fn()
}));

vi.mock("vscode", () => ({
  l10n: {
    t: (message: string, ...values: string[]) =>
      values.reduce((sentence, value, index) => sentence.replace(`{${index}}`, value), message)
  },
  workspace: {
    get textDocuments() {
      return host.documents;
    }
  },
  window: { showInformationMessage: host.info, showErrorMessage: host.error }
}));
vi.mock("@/backend/gitClient", () => ({
  gitClientFactory: () => ({ getInstance: () => ({}) })
}));
vi.mock("@/backend/actions/repository", () => ({ runRepositoryAction: vi.fn() }));
vi.mock("@/extension/watchers/git-repo.watcher");

const BUSY = "Another Git operation is running in this repository. Wait for it to finish.";
const backup: RestoreBackup = {
  path: "f.txt",
  blob: "b".repeat(40),
  mode: 0o100644,
  symlink: false,
  after: "a".repeat(40)
};
const restore: RepositoryAction = {
  kind: "restoreFile",
  plan: { destination: "f.txt" } as FileRestorePlan
};

/** Restores give `backup`; undos run `undo`. */
function backend(undo: () => Promise<void>) {
  vi.mocked(runRepositoryAction).mockImplementation(async (_git, action) =>
    action.kind === "undoRestore" ? undo() : { kind: "restored", backup }
  );
}

/** The kinds of the actions that got as far as Git, in order. */
const ran = () => vi.mocked(runRepositoryAction).mock.calls.map(([, action]) => action.kind);

beforeEach(() => {
  host.documents = [];
});

it("offers the undo once the action has been answered", async () => {
  backend(async () => {});
  host.info.mockResolvedValue(undefined);
  const page = hostPage();

  expect(await page.act("/repo", restore)).toBeNull();

  expect(host.info).toHaveBeenCalledExactlyOnceWith(
    "Restored f.txt. Its previous contents are kept in Git until its next garbage collection.",
    "Undo Restore"
  );
  expect(page.post.mock.invocationCallOrder[0]).toBeLessThan(
    host.info.mock.invocationCallOrder[0]!
  );
});

it("reports a failed undo to the user, after reloading the page", async () => {
  backend(async () => {
    throw new Error("undo failed");
  });
  host.info.mockResolvedValue("Undo Restore");
  const page = hostPage();

  expect(await page.act("/repo", restore)).toBeNull();
  await vi.waitFor(() => expect(host.error).toHaveBeenCalledExactlyOnceWith("undo failed"));

  expect(page.notified("view.refresh")).toEqual([null]);
  expect(page.post.mock.invocationCallOrder.at(-1)).toBeLessThan(
    host.error.mock.invocationCallOrder[0]!
  );
  // The page asked for the restore only, so that is all it has an answer to.
  expect(page.received).toHaveLength(2);
});

it("refuses the undo while another action holds the repository", async () => {
  backend(async () => {});
  const choice = Promise.withResolvers<string>();
  host.info.mockReturnValue(choice.promise);
  const page = hostPage();

  await page.act("/repo", restore);
  const pushed = Promise.withResolvers<void>();
  vi.mocked(runRepositoryAction).mockReturnValueOnce(pushed.promise);
  const pushing = page.act("/repo", { kind: "pushTag", tagName: "v", remote: "origin" });
  choice.resolve("Undo Restore");
  await vi.waitFor(() => expect(host.error).toHaveBeenCalledExactlyOnceWith(BUSY));

  expect(page.notified("view.refresh")).toHaveLength(1);
  expect(ran()).toEqual(["restoreFile", "pushTag"]);

  pushed.resolve();
  expect(await pushing).toBeNull();
});

it("offers an undo of its own after each restore", async () => {
  backend(async () => {});
  host.info.mockResolvedValue("Undo Restore");
  const page = hostPage();

  await page.act("/repo", restore);
  await vi.waitFor(() => expect(page.notified("view.refresh")).toHaveLength(1));
  await page.act("/repo", restore);
  await vi.waitFor(() => expect(page.notified("view.refresh")).toHaveLength(2));

  expect(ran()).toEqual(["restoreFile", "undoRestore", "restoreFile", "undoRestore"]);
  expect(host.error).not.toHaveBeenCalled();
});

it("will not undo over unsaved edits to the restored file", async () => {
  backend(async () => {});
  const choice = Promise.withResolvers<string>();
  host.info.mockReturnValue(choice.promise);
  const page = hostPage();

  await page.act("/repo", restore);
  host.documents.push({ isDirty: true, uri: { scheme: "file", fsPath: "/repo/f.txt" } });
  choice.resolve("Undo Restore");
  await vi.waitFor(() => expect(host.error).toHaveBeenCalled());

  expect(host.error).toHaveBeenCalledWith(
    "Save or revert the unsaved changes to f.txt in the editor first; saving them later would undo the restore."
  );
  expect(page.notified("view.refresh")).toHaveLength(1);
  expect(ran()).toEqual(["restoreFile"]);
});

it("offers nothing after a restore that kept no backup", async () => {
  vi.mocked(runRepositoryAction).mockResolvedValue({ kind: "restored", backup: null });
  const page = hostPage();

  expect(await page.act("/repo", restore)).toBeNull();

  expect(host.info).not.toHaveBeenCalled();
  expect(page.received).toHaveLength(1);
});
