import { beforeEach, expect, test, vi } from "vitest";

import type { RpcMethod } from "@/types";

import { hostPage } from "@tests/extension/host-page";

import { themeGraphColours } from "./manifest";

const host = vi.hoisted(() => ({
  executeCommand: vi.fn(),
  writeText: vi.fn()
}));

vi.mock("vscode", () => ({
  commands: { executeCommand: host.executeCommand },
  env: { language: "en", clipboard: { writeText: host.writeText } },
  l10n: { t: (key: string) => key },
  workspace: {
    workspaceFolders: undefined,
    getConfiguration: () => ({
      get: (_key: string, fallback?: unknown) => fallback,
      inspect: () => undefined
    })
  }
}));

beforeEach(() => {
  host.executeCommand.mockResolvedValue(undefined);
  host.writeText.mockResolvedValue(undefined);
});

/** Send one request from the page and return the one response it gets, whatever its params. */
async function ask(method: RpcMethod, params: unknown = null) {
  const page = hostPage();
  await page.deliver({ kind: "rpc.request", id: "7", method, params });
  expect(page.received).toHaveLength(1);
  return page.received[0];
}

const success = (result: unknown) => ({ kind: "rpc.response", id: "7", success: true, result });
const failure = (message: string) => ({
  kind: "rpc.response",
  id: "7",
  success: false,
  error: { message }
});

test("copies text the page sends", async () => {
  expect(await ask("clipboard.copy", "abc")).toEqual(success(true));
  expect(host.writeText).toHaveBeenCalledExactlyOnceWith("abc");
});

test("refuses to copy something that is not text", async () => {
  expect(await ask("clipboard.copy", 5)).toEqual(failure("Invalid copyToClipboard parameters"));
  expect(host.writeText).not.toHaveBeenCalled();
});

test("starts VS Code's repository initialization, whatever params come along", async () => {
  expect(await ask("git.init", { x: 1 })).toEqual(success(true));
  expect(host.executeCommand).toHaveBeenCalledExactlyOnceWith("git.init");
});

test("reports why repository initialization could not start", async () => {
  host.executeCommand.mockRejectedValueOnce(new Error("command 'git.init' not found"));
  expect(await ask("git.init")).toEqual(failure("command 'git.init' not found"));
});

test("lists no repositories without workspace folders", async () => {
  expect(await ask("repo.scan")).toEqual(success({ repos: [] }));
});

test.each([
  ["settings.open", ["workbench.action.openSettings", "branchwise"]],
  ["docs.open", ["branchwise.openDocumentation"]],
  ["walkthrough.open", ["branchwise.openWalkthrough"]],
  ["scm.show", ["workbench.view.scm"]],
  ["git.clone", ["git.clone"]],
  ["folder.open", ["vscode.openFolder"]]
] as const)("opens what %s asks for", async (method, command) => {
  expect(await ask(method)).toEqual(success(true));
  expect(host.executeCommand).toHaveBeenCalledExactlyOnceWith(...command);
});

test("hands the page its strings and settings", async () => {
  const response = (await ask("webview.initialize")) as {
    success: boolean;
    result: { l10n: Record<string, string>; config: unknown };
  };
  expect(response.success).toBe(true);
  expect(response.result.l10n["repo"]).toBe("Repository");
  expect(Object.keys(response.result.l10n).length).toBeGreaterThan(100);
  expect(response.result.config).toEqual({
    autoCenterCommitDetailsView: true,
    branchHoverPreview: true,
    commitHoverCards: true,
    commitDetailsPosition: "inline",
    conflictForecast: "localAndRemote",
    dateFormat: "Date & Time",
    dateSeparators: true,
    dragAndDrop: true,
    graphColours: themeGraphColours,
    graphStyle: "rounded",
    initialLoadCommits: 300,
    issueLinks: [],
    loadMoreCommits: 100,
    markAppliedCommits: true,
    locale: "en",
    rowDensity: "default",
    overviewMarkers: true,
    showChangesColumn: false,
    showCurrentBranchByDefault: false,
    showNearestBranch: true,
    showWorktrees: true,
    singleKeyShortcuts: true
  });
});
