import * as fs from "node:fs";
import * as path from "node:path";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadRestorePlan } from "@/backend/queries/history";

import { gitOutput, makeRepo } from "@tests/backend/helpers";
import { hostPage } from "@tests/extension/host-page";

const mocks = vi.hoisted(() => ({
  documents: [] as { isDirty: boolean; uri: { scheme: string; fsPath: string } }[],
  info: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  executeCommand: vi.fn()
}));

vi.mock("vscode", () => ({
  l10n: {
    t: (message: string, ...args: string[]) =>
      args.reduce((text, arg, index) => text.replace(`{${index}}`, arg), message)
  },
  workspace: {
    get textDocuments() {
      return mocks.documents;
    }
  },
  window: {
    showInformationMessage: mocks.info,
    showWarningMessage: mocks.warning,
    showErrorMessage: mocks.error
  },
  commands: { executeCommand: mocks.executeCommand },
  Uri: {
    file: (fsPath: string) => ({ fsPath }),
    from: (parts: Record<string, string>) => parts
  }
}));
vi.mock("@/extension/watchers/git-repo.watcher");

let repo: string;
let historical: string;
const local = Buffer.from([0, 13, 10, 255, 42]);

beforeEach(() => {
  mocks.documents = [];
  mocks.info.mockReset();
  repo = makeRepo();
  fs.writeFileSync(path.join(repo, "f"), "historical");
  gitOutput(["commit", "-qam", "historical"], repo);
  historical = gitOutput(["rev-parse", "HEAD"], repo);
  fs.writeFileSync(path.join(repo, "f"), local);
});
afterEach(() => fs.rmSync(repo, { recursive: true, force: true }));

const contents = () => fs.readFileSync(path.join(repo, "f"));

/** Restore the file as it was in the commit, or preview that, and resolve with why it failed. */
async function run(kind: "restoreFile" | "previewFileRestore", page = hostPage()) {
  const plan = await loadRestorePlan(createGit(repo, "git"), historical, "f", "f");
  return page.act(repo, { kind, plan });
}

/** Open an editor with unsaved changes to the `f` in `folder`. */
const dirtyEditor = (folder = repo) =>
  mocks.documents.push({ isDirty: true, uri: { scheme: "file", fsPath: path.join(folder, "f") } });

it("refuses to restore over unsaved editor changes", async () => {
  dirtyEditor();
  expect(await run("restoreFile")).toMatch(/unsaved/);
  expect(contents()).toEqual(local);
  expect(mocks.info).not.toHaveBeenCalled();
});

it("refuses to restore over unsaved changes in an editor that reached the file through a link", async () => {
  // A workspace opened through a symbolic link names its files by the link, Git by the folder.
  const link = repo + "-link";
  fs.symlinkSync(repo, link, "junction");
  try {
    dirtyEditor(link);
    expect(await run("restoreFile")).toMatch(/unsaved/);
    expect(contents()).toEqual(local);
  } finally {
    fs.rmSync(link, { force: true });
  }
});

it("restores beside unsaved changes to another file of the same name", async () => {
  const elsewhere = fs.mkdtempSync(repo + "-other-");
  try {
    dirtyEditor(elsewhere);
    expect(await run("restoreFile")).toBeNull();
    expect(contents().toString()).toBe("historical");
  } finally {
    fs.rmSync(elsewhere, { recursive: true, force: true });
  }
});

it("tells the graph open now when an action ends after its own panel has closed", async () => {
  // The panel is closed, and perhaps opened again, while the action runs. Its answer goes to
  // the panel that is gone, and the watcher is kept quiet for the action's own writes, so
  // without this the graph showing now would never learn that the repository changed.
  const plan = await loadRestorePlan(createGit(repo, "git"), historical, "f", "f");
  const closed = hostPage();
  const running = closed.act(repo, { kind: "restoreFile", plan });
  closed.close();
  const open = hostPage();
  expect(await running).toBeUndefined();

  expect(contents().toString()).toBe("historical");
  expect(closed.received).toEqual([]);
  expect(open.received).toEqual([
    expect.objectContaining({ name: "repo.updated", message: { path: repo } })
  ]);
  open.close();
});

it("leaves the refresh to its own page while that is open", async () => {
  const page = hostPage();
  expect(await run("restoreFile", page)).toBeNull();
  // Its answer is all it is sent.
  expect(page.received).toHaveLength(1);
});

it("warns that a preview shows unsaved changes", async () => {
  dirtyEditor();
  expect(await run("previewFileRestore")).toBeNull();
  expect(mocks.warning).toHaveBeenCalledOnce();
  expect(mocks.executeCommand).toHaveBeenCalledWith(
    "vscode.diff",
    expect.anything(),
    expect.anything(),
    expect.anything(),
    expect.anything()
  );
});

it("offers Undo Restore, which puts back the replaced bytes", async () => {
  const choice = Promise.withResolvers<string>();
  mocks.info.mockReturnValue(choice.promise);
  const page = hostPage();
  expect(await run("restoreFile", page)).toBeNull();
  expect(contents().toString()).toBe("historical");
  expect(mocks.info).toHaveBeenCalledWith(expect.stringContaining("Restored f."), "Undo Restore");
  choice.resolve("Undo Restore");
  await vi.waitFor(() => expect(page.notified("view.refresh")).toEqual([null]));
  expect(contents()).toEqual(local);
  expect(mocks.error).not.toHaveBeenCalled();
});

it("leaves the restore in place when Undo is dismissed", async () => {
  mocks.info.mockResolvedValue(undefined);
  const page = hostPage();
  await run("restoreFile", page);
  await Promise.resolve();
  expect(page.notified("view.refresh")).toEqual([]);
  expect(contents().toString()).toBe("historical");
});
