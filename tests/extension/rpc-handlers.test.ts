import { beforeEach, describe, expect, expectTypeOf, test, vi } from "vitest";

import type { RpcHandlers } from "@/backend/rpcServer";
import { editorHandlers } from "@/extension/rpc/handlers";
import type { RpcMethod, RpcMethodMap } from "@/types";

const delegates = vi.hoisted(() => ({
  copyToClipboard: vi.fn(),
  webviewInitialize: vi.fn(),
  initializeRepo: vi.fn(),
  cloneRepo: vi.fn(),
  openFolder: vi.fn(),
  scanRepos: vi.fn(),
  openExtensionSettings: vi.fn(),
  runCommand: vi.fn(),
  showGoTo: vi.fn(),
  openUrl: vi.fn()
}));

vi.mock("@/extension/handlers/clipboard", () => ({ copyToClipboard: delegates.copyToClipboard }));
vi.mock("@/extension/handlers/initialize", () => ({
  webviewInitialize: delegates.webviewInitialize
}));
vi.mock("@/extension/handlers/initialize-repo", () => ({
  initializeRepo: delegates.initializeRepo,
  cloneRepo: delegates.cloneRepo,
  openFolder: delegates.openFolder
}));
vi.mock("@/extension/handlers/scan-repo", () => ({ scanRepos: delegates.scanRepos }));
vi.mock("@/extension/handlers/open-settings", () => ({
  openExtensionSettings: delegates.openExtensionSettings
}));
vi.mock("@/extension/handlers/onboarding", () => ({ runCommand: delegates.runCommand }));
vi.mock("@/extension/handlers/go-to", () => ({ showGoTo: delegates.showGoTo }));
vi.mock("@/extension/handlers/open-url", () => ({ openUrl: delegates.openUrl }));

beforeEach(() => {
  for (const [name, delegate] of Object.entries(delegates)) {
    delegate.mockReset();
    delegate.mockResolvedValue(`from ${name}`);
  }
});

/** Call a handler the way the RPC server does: through the loosely typed table. */
function call(method: string, params: unknown) {
  const table = editorHandlers as Readonly<Record<string, (params: unknown) => unknown>>;
  return table[method]!(params);
}

describe("the editor's handlers", () => {
  test("is a plain object with one function per method", () => {
    expect(Object.getPrototypeOf(editorHandlers)).toBe(Object.prototype);
    expect(Object.keys(editorHandlers).toSorted()).toEqual([
      "clipboard.copy",
      "docs.open",
      "folder.open",
      "git.clone",
      "git.init",
      "goTo.show",
      "repo.scan",
      "scm.show",
      "settings.open",
      "url.open",
      "walkthrough.open",
      "webview.initialize"
    ]);
    for (const handler of Object.values(editorHandlers)) {
      expect(handler).toBeTypeOf("function");
    }
  });

  test("matches the method map at compile time", () => {
    expectTypeOf(editorHandlers).toExtend<Partial<RpcHandlers>>();
    // The rest is answered by the graph page and the Git service.
    expectTypeOf<Exclude<RpcMethod, keyof typeof editorHandlers>>().toEqualTypeOf<
      | "page.ready"
      | "diff.open"
      | "repo.open"
      | "repo.save"
      | "git.branches"
      | "git.commits"
      | "git.commitDetails"
      | "git.remotes"
      | "git.query"
      | "git.action"
    >();
    expectTypeOf<Awaited<ReturnType<(typeof editorHandlers)["repo.scan"]>>>().toEqualTypeOf<
      RpcMethodMap["repo.scan"]["result"]
    >();
  });

  test.each([
    ["clipboard.copy", delegates.copyToClipboard, ["p"]],
    ["webview.initialize", delegates.webviewInitialize, []],
    ["git.init", delegates.initializeRepo, []],
    ["git.clone", delegates.cloneRepo, []],
    ["folder.open", delegates.openFolder, []],
    ["repo.scan", delegates.scanRepos, []],
    ["settings.open", delegates.openExtensionSettings, []],
    ["docs.open", delegates.runCommand, ["branchwise.openDocumentation"]],
    ["walkthrough.open", delegates.runCommand, ["branchwise.openWalkthrough"]],
    ["scm.show", delegates.runCommand, ["workbench.view.scm"]],
    ["goTo.show", delegates.showGoTo, ["p"]],
    ["url.open", delegates.openUrl, ["p"]]
  ])("answers %s through its delegate", async (method, delegate, args) => {
    const answer = call(method, "p");
    expect(delegate).toHaveBeenCalledExactlyOnceWith(...args);
    await expect(answer).resolves.toBe(await delegate.mock.results[0]!.value);
  });

  test("passes a rejection on unchanged", async () => {
    const failure = new Error("x");
    delegates.scanRepos.mockRejectedValueOnce(failure);
    await expect(call("repo.scan", null)).rejects.toBe(failure);
  });

  test("passes a synchronous throw on unchanged", () => {
    const failure = new Error("sync");
    delegates.copyToClipboard.mockImplementationOnce(() => {
      throw failure;
    });
    expect(() => call("clipboard.copy", "text")).toThrow(failure);
  });

  test("ignores params for every method that takes none", () => {
    call("git.init", { x: 1 });
    call("git.clone", "https://example.com/x.git");
    call("folder.open", "/elsewhere");
    call("settings.open", [1, 2]);
    expect(delegates.initializeRepo).toHaveBeenCalledExactlyOnceWith();
    expect(delegates.cloneRepo).toHaveBeenCalledExactlyOnceWith();
    expect(delegates.openFolder).toHaveBeenCalledExactlyOnceWith();
    expect(delegates.openExtensionSettings).toHaveBeenCalledExactlyOnceWith();
  });
});
