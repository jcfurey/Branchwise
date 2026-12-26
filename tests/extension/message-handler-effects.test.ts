import { beforeEach, describe, expect, it, vi } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { openConflict } from "@/extension/conflicts";
import { muteGitRepoWatcher, unmuteGitRepoWatcher } from "@/extension/watchers/git-repo.watcher";
import { invalidateWorkspaceScan } from "@/extension/workspace-scan";

import { legacyPage } from "@tests/extension/legacy-page";

const editor = vi.hoisted(() => ({
  executeCommand: vi.fn(),
  openTextDocument: vi.fn(),
  showTextDocument: vi.fn(),
  showInformationMessage: vi.fn()
}));

vi.mock("vscode", () => ({
  l10n: {
    t: (message: string, ...values: string[]) =>
      values.reduce((sentence, value, index) => sentence.replace(`{${index}}`, value), message)
  },
  workspace: { textDocuments: [], openTextDocument: editor.openTextDocument },
  window: {
    showTextDocument: editor.showTextDocument,
    showInformationMessage: editor.showInformationMessage
  },
  commands: { executeCommand: editor.executeCommand },
  Uri: {
    file: (fsPath: string) => ({ scheme: "file", fsPath }),
    // Enough of a URI for the diff provider's encoders: its parts, and `with` to change one.
    from: (parts: object) => ({
      ...parts,
      with(change: object) {
        return { ...this, ...change };
      }
    })
  }
}));
vi.mock("@/backend/gitClient", () => ({
  gitClientFactory: (repo: string) => ({ getInstance: () => ({ client: repo }) })
}));
vi.mock("@/backend/actions/repository", () => ({ runRepositoryAction: vi.fn() }));
vi.mock("@/extension/conflicts", () => ({ openConflict: vi.fn() }));
vi.mock("@/extension/workspace-scan", () => ({
  listRepos: vi.fn(),
  invalidateWorkspaceScan: vi.fn()
}));
vi.mock("@/extension/watchers/git-repo.watcher", () => ({
  selectWatchedRepo: vi.fn(),
  muteGitRepoWatcher: vi.fn(),
  unmuteGitRepoWatcher: vi.fn()
}));

const HASH = "0123456789abcdef0123456789abcdef01234567";
const ABSENT = "0".repeat(40);

/** A branchwise document of `path` at `commit` in /repo, as the diff provider encodes it. */
const document = (path: string, commit: string, blob = false) =>
  expect.objectContaining({
    scheme: "branchwise",
    path,
    query: `commit=${commit}&repo=%2Frepo${blob ? "&blob=1" : ""}`
  });

/** The same as a file, which VS Code's previews can read. */
const file = (path: string, commit: string, blob = false) => ({
  scheme: "branchwise-file",
  path: `/${path}`,
  query: `commit=${commit}&repo=%2Frepo${blob ? "&blob=1" : ""}`
});

/** What VS Code was asked to open, with the parts of each URI that name its contents. */
const commandsRun = () =>
  editor.executeCommand.mock.calls.map((call) =>
    call.map((argument: unknown) => {
      const { scheme, path, query } = (argument ?? {}) as Record<string, unknown>;
      return path === undefined ? argument : { scheme, path, query };
    })
  );

/** Run one repository action in /repo whose backend call produces `effect`. */
async function produce(effect: unknown, action: unknown = { kind: "stash" }) {
  vi.mocked(runRepositoryAction).mockResolvedValueOnce(effect as never);
  const page = legacyPage();
  await page.send({ command: "repositoryAction", repo: "/repo", requestId: "fx", action });
  return page;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("what a repository action opens", () => {
  it("opens a worktree folder in a new window before answering", async () => {
    const page = await produce(
      { kind: "worktree", path: "/wt" },
      { kind: "openWorktree", path: "/wt" }
    );

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.openFolder",
      { scheme: "file", fsPath: "/wt" },
      true
    );
    expect(page.received).toEqual([
      { command: "repositoryAction", status: null, requestId: "fx", repo: "/repo" }
    ]);
    expect(editor.executeCommand.mock.invocationCallOrder[0]).toBeLessThan(
      page.post.mock.invocationCallOrder[0]!
    );
  });

  it("shows a worktree folder in the system's file manager", async () => {
    const page = await produce(
      { kind: "reveal", path: "/wt" },
      { kind: "revealWorktree", path: "/wt" }
    );

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith("revealFileInOS", {
      scheme: "file",
      fsPath: "/wt"
    });
    expect(page.received).toEqual([
      { command: "repositoryAction", status: null, requestId: "fx", repo: "/repo" }
    ]);
  });

  it("hands a conflict to the conflict opener", async () => {
    const page = await produce({ kind: "conflict", path: "/repo/c.txt", status: "UU" });

    expect(openConflict).toHaveBeenCalledExactlyOnceWith("/repo/c.txt", "UU");
    expect(page.received).toEqual([expect.objectContaining({ status: null })]);
  });

  it("shows a text document as a diff preview", async () => {
    const opened = { uri: "untitled:diff" };
    editor.openTextDocument.mockResolvedValueOnce(opened);
    const page = await produce({ kind: "document", text: "diff text" });

    expect(editor.openTextDocument).toHaveBeenCalledExactlyOnceWith({
      language: "diff",
      content: "diff text"
    });
    expect(editor.showTextDocument).toHaveBeenCalledExactlyOnceWith(opened, { preview: true });
    expect(editor.showTextDocument.mock.invocationCallOrder[0]).toBeLessThan(
      page.post.mock.invocationCallOrder[0]!
    );
  });

  it("compares two revisions, marking a missing side with an empty set sign", async () => {
    await produce({ kind: "diff", left: HASH, right: null, before: "a.txt", after: "b.txt" });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.diff",
      document("a.txt", HASH),
      document("b.txt", ABSENT),
      "b.txt (01234567 ↔ ∅)",
      { preview: true }
    );
  });

  it("compares an unstaged file with the file on disk", async () => {
    await produce({
      kind: "workingTreeDiff",
      before: "o.txt",
      after: "n.txt",
      left: null,
      right: null,
      workingPath: "/repo/n.txt",
      staged: false
    });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.diff",
      document("o.txt", ABSENT, true),
      { scheme: "file", fsPath: "/repo/n.txt" },
      "n.txt (Working Tree Changes)",
      { preview: true }
    );
  });

  it("compares a staged file between two index blobs", async () => {
    await produce({
      kind: "workingTreeDiff",
      before: "o.txt",
      after: "n.txt",
      left: HASH,
      right: HASH,
      workingPath: null,
      staged: true
    });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.diff",
      document("o.txt", HASH, true),
      document("n.txt", HASH, true),
      "n.txt (Staged Changes)",
      { preview: true }
    );
  });

  it("opens a file as it was in a commit", async () => {
    await produce({ kind: "historicalFile", hash: HASH, path: "dir/h.txt" });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.open",
      document("dir/h.txt", HASH),
      { preview: true },
      "h.txt (01234567)"
    );
  });

  it("opens the work tree's own copy of a file", async () => {
    await produce({ kind: "workingFile", path: "/repo/dir/h.txt" });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.open",
      { scheme: "file", fsPath: "/repo/dir/h.txt" },
      { preview: true }
    );
  });

  it.each([
    [false, document("s.txt", ABSENT)],
    [true, { scheme: "file", fsPath: "/repo/d.txt" }]
  ])("previews a restore whose destination exists: %s", async (exists, left) => {
    await produce({
      kind: "restoreDiff",
      hash: HASH,
      sourcePath: "s.txt",
      destination: "/repo/d.txt",
      exists
    });

    expect(editor.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.diff",
      left,
      document("s.txt", HASH),
      "/repo/d.txt ↔ 0123456789ab",
      { preview: true }
    );
  });

  it.each(["p.png", "dir.d/i.SVG", "a.avif", "m.mp4", "s.ogg", "d.pdf", ".png"])(
    "hands files rather than documents to VS Code's preview of %s",
    async (name) => {
      // Without them, VS Code's tab says that the editor could not be opened.
      await produce({ kind: "historicalFile", hash: HASH, path: name });
      await produce({ kind: "diff", left: HASH, right: HASH, before: name, after: name });
      await produce({
        kind: "workingTreeDiff",
        before: name,
        after: name,
        left: HASH,
        right: null,
        workingPath: `/repo/${name}`,
        staged: false
      });
      await produce({
        kind: "restoreDiff",
        hash: HASH,
        sourcePath: name,
        destination: `/repo/${name}`,
        exists: true
      });

      const last = name.slice(name.lastIndexOf("/") + 1);
      const working = { scheme: "file", fsPath: `/repo/${name}` };
      const at = file(name, HASH);
      const options = { preview: true };
      expect(commandsRun()).toEqual([
        ["vscode.open", at, options, `${last} (01234567)`],
        ["vscode.diff", at, at, `${name} (01234567 ↔ 01234567)`, options],
        ["vscode.diff", file(name, HASH, true), working, `${name} (Working Tree Changes)`, options],
        ["vscode.diff", working, at, `/repo/${name} ↔ 0123456789ab`, options]
      ]);
    }
  );

  it("opens the one version of a picture that exists on one side only", async () => {
    // The preview fails for an empty side, and then neither side shows.
    const sides = { before: "p.png", after: "p.png" };
    await produce({ kind: "diff", left: null, right: HASH, ...sides });
    await produce({ kind: "diff", left: HASH, right: null, ...sides });
    const change = { kind: "workingTreeDiff", ...sides, left: null, right: null };
    await produce({ ...change, workingPath: "/repo/p.png", staged: false });
    await produce({ ...change, left: HASH, workingPath: null, staged: false });
    await produce({
      kind: "restoreDiff",
      hash: HASH,
      sourcePath: "p.png",
      destination: "/repo/p.png",
      exists: false
    });

    const options = { preview: true };
    expect(commandsRun()).toEqual([
      ["vscode.open", file("p.png", HASH), options, "p.png (∅ ↔ 01234567)"],
      ["vscode.open", file("p.png", HASH), options, "p.png (01234567 ↔ ∅)"],
      [
        "vscode.open",
        { scheme: "file", fsPath: "/repo/p.png" },
        options,
        "p.png (Working Tree Changes)"
      ],
      ["vscode.open", file("p.png", HASH, true), options, "p.png (Working Tree Changes)"],
      ["vscode.open", file("p.png", HASH), options, "/repo/p.png ↔ 0123456789ab"]
    ]);
  });

  it("compares a picture with a file of another kind as text", async () => {
    await produce({ kind: "diff", left: HASH, right: HASH, before: "p.svg", after: "p.txt" });
    await produce({ kind: "diff", left: HASH, right: HASH, before: "p.png", after: "p.pdf" });

    for (const [index, after] of ["p.txt", "p.pdf"].entries()) {
      expect(editor.executeCommand).toHaveBeenNthCalledWith(
        index + 1,
        "vscode.diff",
        document(index === 0 ? "p.svg" : "p.png", HASH),
        document(after, HASH),
        `${after} (01234567 ↔ 01234567)`,
        { preview: true, override: false }
      );
    }
  });

  it("reports an editor that refuses to open as the action's failure", async () => {
    editor.executeCommand.mockRejectedValueOnce(new Error("editor refused"));
    const page = await produce({ kind: "historicalFile", hash: HASH, path: "dir/h.txt" });

    expect(page.received).toEqual([
      { command: "repositoryAction", status: "editor refused", requestId: "fx", repo: "/repo" }
    ]);
    expect(muteGitRepoWatcher).toHaveBeenCalledExactlyOnceWith("/repo");
    expect(unmuteGitRepoWatcher).toHaveBeenCalledExactlyOnceWith("/repo");
  });

  it("opens nothing for an action without an effect", async () => {
    const page = await produce(undefined);

    expect(editor.executeCommand).not.toHaveBeenCalled();
    expect(editor.showInformationMessage).not.toHaveBeenCalled();
    expect(page.received).toEqual([expect.objectContaining({ status: null })]);
  });
});

describe("submodule actions", () => {
  it("drop the cached workspace scan only when they succeed", async () => {
    const submodule = { kind: "submodule", path: "sub", operation: "update", recorded: HASH };
    vi.mocked(runRepositoryAction)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("update failed"));
    const page = legacyPage();

    await page.send({
      command: "repositoryAction",
      repo: "/repo",
      requestId: "1",
      action: submodule
    });
    await page.send({
      command: "repositoryAction",
      repo: "/repo",
      requestId: "2",
      action: submodule
    });

    // Only what is inside the repository can have changed.
    expect(invalidateWorkspaceScan).toHaveBeenCalledExactlyOnceWith(["/repo"]);
    expect(page.received.map((message) => "status" in message && message.status)).toEqual([
      null,
      "update failed"
    ]);
  });
});
