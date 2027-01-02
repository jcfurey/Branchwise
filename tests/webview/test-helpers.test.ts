// @vitest-environment jsdom
// Pins the parts of the shared modules that other webview tests lean on without saying so.
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  onTestFinished,
  vi
} from "vitest";

import type { RpcMethodMap, WebviewConfig } from "@/types";
import { refresh } from "@/webview/lib/actions";
import { rpcClient, type RpcAnswer } from "@/webview/lib/rpc-client";
import { selectedBranch, selectedRepo } from "@/webview/lib/stores";
import * as settingsHolder from "@/webview/lib/webview-config";

import * as protocol from "@tests/webview/protocol";
import * as setup from "@tests/webview/setup";
import * as helpers from "@tests/webview/test-utils";

type SettingsModule = typeof import("@/webview/lib/webview-config");
type RpcClientModule = typeof import("@/webview/lib/rpc-client");

/** The settings the helper must hand over; other tests assert on each of these values. */
const expectedSettings: WebviewConfig = {
  autoCenterCommitDetailsView: true,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  dateFormat: "Date & Time",
  dateSeparators: true,
  dragAndDrop: true,
  graphColours: [],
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
};

// The global as the setup file installed it for this file, put back after every test.
const installedGlobal = Object.getOwnPropertyDescriptor(globalThis, "acquireVsCodeApi");
let installedStrings: PropertyDescriptor | undefined;
let firstSetupResult: unknown = "not called";

beforeAll(() => {
  firstSetupResult = helpers.setupWebviewTest();
  installedStrings = Object.getOwnPropertyDescriptor(window, "l10n");
});

afterEach(() => {
  vi.doUnmock("@/webview/lib/webview-config");
  vi.doUnmock("@/webview/lib/rpc-client");
  if (installedGlobal !== undefined) {
    Object.defineProperty(globalThis, "acquireVsCodeApi", installedGlobal);
  }
  if (installedStrings !== undefined) {
    Object.defineProperty(window, "l10n", installedStrings);
  }
});

/** A newly evaluated copy of the helpers, with its own setup module and product modules. */
async function freshHelpers() {
  vi.resetModules();
  return import("@tests/webview/test-utils");
}

/** Counts the `message` listeners added to the window from now until the test ends. */
function countMessageListeners(): () => number {
  const spy = vi.spyOn(window, "addEventListener");
  onTestFinished(() => spy.mockRestore());
  return () => spy.mock.calls.filter(([type]) => type === "message").length;
}

describe("the setup module", () => {
  it("exports the API stand-in and nothing else", () => {
    expect(Object.keys(setup)).toEqual(["vscodeApi"]);
    expect(Object.hasOwn(setup, "default")).toBe(false);
  });

  it("builds the stand-in from three mock functions, in a fixed order", () => {
    expect(Object.getOwnPropertyNames(setup.vscodeApi)).toEqual([
      "getState",
      "setState",
      "postMessage"
    ]);
    for (const member of Object.values(setup.vscodeApi)) {
      expect(vi.isMockFunction(member)).toBe(true);
    }
  });

  it("has the mocks answer undefined, not null, until a test decides otherwise", () => {
    expect(setup.vscodeApi.getState()).toBe(undefined);
    expect(setup.vscodeApi.setState({ scroll: 12 })).toBe(undefined);
    expect(setup.vscodeApi.postMessage({ kind: "ping" })).toBe(undefined);
  });

  it("installs acquireVsCodeApi as a hidden, read-only but replaceable mock", () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, "acquireVsCodeApi");

    expect(descriptor).toMatchObject({ configurable: true, enumerable: false, writable: false });
    expect(vi.isMockFunction(descriptor?.value)).toBe(true);
    expect(acquireVsCodeApi()).toBe(setup.vscodeApi);
    expect(acquireVsCodeApi()).toBe(setup.vscodeApi);

    const replacement = vi.fn(() => setup.vscodeApi);
    Object.defineProperty(globalThis, "acquireVsCodeApi", {
      value: replacement,
      configurable: true
    });
    expect(acquireVsCodeApi).toBe(replacement);
  });

  it("neither calls the global, defines strings, nor fakes timers while it loads", async () => {
    Reflect.deleteProperty(window, "l10n");
    vi.resetModules();

    await import("@tests/webview/setup");

    expect(vi.mocked(acquireVsCodeApi).mock.calls).toEqual([]);
    expect("l10n" in window).toBe(false);
    expect(Object.keys(document.documentElement.dataset)).toEqual([]);
    expect(vi.isFakeTimers()).toBe(false);
  });

  it("makes a new stand-in, and a global that hands it out, when loaded after a reset", async () => {
    const previousGlobal = acquireVsCodeApi;
    vi.resetModules();

    const again = await import("@tests/webview/setup");

    expect(again.vscodeApi).not.toBe(setup.vscodeApi);
    expect(acquireVsCodeApi).not.toBe(previousGlobal);
    expect(acquireVsCodeApi()).toBe(again.vscodeApi);
  });
});

describe("the mocks from one test to the next", () => {
  const posted = { kind: "carried-over" };
  const saved = { kept: "between tests" };

  it("are used by a first test", () => {
    setup.vscodeApi.postMessage(posted);
    setup.vscodeApi.setState(saved);
    setup.vscodeApi.getState.mockReturnValue(saved);
  });

  it("still hold its calls and its return values in the next", () => {
    expect(setup.vscodeApi.postMessage).toHaveBeenCalledWith(posted);
    expect(setup.vscodeApi.setState).toHaveBeenCalledWith(saved);
    expect(setup.vscodeApi.getState()).toBe(saved);

    setup.vscodeApi.getState.mockReset();
    expect(setup.vscodeApi.getState()).toBe(undefined);
  });
});

describe("setupWebviewTest", () => {
  it("is one of exactly two exports", () => {
    expect(Object.keys(helpers).toSorted()).toEqual(["dropReads", "setupWebviewTest"]);
    expectTypeOf(helpers.setupWebviewTest).parameters.toEqualTypeOf<[]>();
    expectTypeOf(helpers.setupWebviewTest).returns.toEqualTypeOf<void>();
  });

  it("returns nothing, and leaves the page with the shared settings", () => {
    expect(firstSetupResult).toBe(undefined);
    expect(settingsHolder.getWebviewConfig()).toStrictEqual(expectedSettings);
  });

  it("leaves the settings, and their palette, open to changes in place", () => {
    const settings = settingsHolder.getWebviewConfig();
    expect(Object.isFrozen(settings)).toBe(false);
    expect(Object.isFrozen(settings.graphColours)).toBe(false);

    Object.assign(settings, { locale: "pt-br", loadMoreCommits: 42 });
    expect(settingsHolder.getWebviewConfig()).toMatchObject({
      locale: "pt-br",
      loadMoreCommits: 42
    });
    Object.assign(settings, { locale: "en", loadMoreCommits: 100 });
  });

  it("passes the same settings object on every call", async () => {
    const initialize = vi.fn<SettingsModule["initializeWebviewConfig"]>();
    vi.doMock("@/webview/lib/webview-config", async (importOriginal) => ({
      ...(await importOriginal<SettingsModule>()),
      initializeWebviewConfig: initialize
    }));
    const fresh = await freshHelpers();

    fresh.setupWebviewTest();
    fresh.setupWebviewTest();

    expect(initialize).toHaveBeenCalledTimes(2);
    const [first, second] = initialize.mock.calls.map(([settings]) => settings);
    expect(first).toBe(second);
    expect(first).toStrictEqual(expectedSettings);
  });

  it("refuses a second call in one module graph before it touches anything else", async () => {
    const fresh = await freshHelpers();
    fresh.setupWebviewTest();
    const earlierStrings = { placeholder: "kept" };
    Object.defineProperty(window, "l10n", { value: earlierStrings, configurable: true });

    const added = countMessageListeners();

    expect(() => fresh.setupWebviewTest()).toThrowError(
      /^Webview configuration is already initialized$/
    );
    expect(window.l10n).toBe(earlierStrings);
    expect(added()).toBe(0);
  });

  it("gives window.l10n every key as its own name", () => {
    const strings: object = window.l10n;

    expect(window.l10n.repo).toBe("repo");
    expect(window.l10n.branchDisplay).toBe("branchDisplay");
    expect(Reflect.get(strings, "surelyNotAString")).toBe("surelyNotAString");
    expect(Reflect.get(strings, Symbol.asyncIterator)).toBe("Symbol(Symbol.asyncIterator)");
  });

  it("gives window.l10n no keys of its own", () => {
    expect("repo" in window.l10n).toBe(false);
    expect(Object.keys(window.l10n)).toEqual([]);
    expect(JSON.stringify(window.l10n)).toBe("{}");
  });

  it("defines window.l10n so that a test can define it again", () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, "l10n");
    expect(descriptor).toMatchObject({ configurable: true, enumerable: false, writable: false });

    const other = { repo: "Depot" };
    Object.defineProperty(window, "l10n", { value: other, configurable: true });
    expect(window.l10n).toBe(other);
  });

  it("adds one message listener, which hands notifications to the page", async () => {
    const init = vi.fn<RpcClientModule["rpcClient"]["init"]>();
    vi.doMock("@/webview/lib/rpc-client", async (importOriginal) => {
      const original = await importOriginal<RpcClientModule>();
      init.mockImplementation(original.rpcClient.init);
      return { ...original, rpcClient: { ...original.rpcClient, init } };
    });
    const fresh = await freshHelpers();
    const added = countMessageListeners();

    fresh.setupWebviewTest();

    expect(added()).toBe(1);
    const { receiveNotification } = await import("@/webview/lib/notifications");
    expect(init).toHaveBeenCalledExactlyOnceWith(receiveNotification);
  });
});

describe("dropReads", () => {
  it("leaves the page with nothing to stop", () => {
    selectedRepo.value = "/work/orchard";
    selectedBranch.value = "main";
    refresh();

    helpers.dropReads();

    expect(selectedRepo.value).toBeUndefined();
    setup.vscodeApi.postMessage.mockClear();
    selectedRepo.value = "/work/orchard";
    selectedBranch.value = "main";
    refresh();
    expect(protocol.posted().map((message) => message.kind)).toEqual([
      "rpc.request",
      "rpc.request",
      "rpc.request"
    ]);
  });
});

describe("the protocol helpers", () => {
  const repo = "/srv/checkouts/orchard";
  const settle = vi.fn<(answer: RpcAnswer<"git.query">) => void>();

  beforeEach(() => {
    setup.vscodeApi.postMessage.mockClear();
    settle.mockClear();
  });

  it("list what was posted in order, as the objects posted, and read it only", () => {
    rpcClient.call("git.commitDetails", { repo, commitHash: "a" });
    const scan = rpcClient.call("repo.scan", null);
    rpcClient.call("git.commitDetails", { repo, commitHash: "b" });
    scan.cancel();
    const messages = setup.vscodeApi.postMessage.mock.calls.map(([message]) => message);

    expect(protocol.posted()).toEqual(messages);
    expect(protocol.methods()).toEqual(["git.commitDetails", "repo.scan", "git.commitDetails"]);
    expect(protocol.paramsOf("git.commitDetails")).toEqual([
      { repo, commitHash: "a" },
      { repo, commitHash: "b" }
    ]);
    expect(protocol.sent("git.commitDetails")[0]).toBe(messages[0]);
    expect(protocol.latest("git.commitDetails")).toBe(messages[2]);
    expect(protocol.latest("git.commitDetails")).toBe(messages[2]);
    expect(protocol.isCancelled(protocol.latest("repo.scan"))).toBe(true);
    expect(protocol.isCancelled(protocol.latest("git.commitDetails"))).toBe(false);
    expect(setup.vscodeApi.postMessage).toHaveBeenCalledTimes(4);
  });

  it("find queries and actions by what they ask for", () => {
    rpcClient.call("git.query", { repo, query: { kind: "state" } });
    rpcClient.call("git.query", { repo, query: { kind: "stashes" } });
    rpcClient.call("git.action", { repo, action: { kind: "deleteTag", tagName: "v1" } });

    expect(protocol.sentQueries("state")).toEqual([protocol.sent("git.query")[0]]);
    expect(protocol.latestQuery("stashes")).toBe(protocol.latest("git.query"));
    expect(protocol.actions()).toEqual([{ repo, action: { kind: "deleteTag", tagName: "v1" } }]);
  });

  it("throw, naming what is missing, when nothing of the kind was posted", () => {
    rpcClient.call("git.query", { repo, query: { kind: "state" } });

    expect(() => protocol.latest("git.commits")).toThrowError(/^The page has sent no git.commits$/);
    expect(() => protocol.latestQuery("stashes")).toThrowError(
      /^The page has sent no stashes query$/
    );
    setup.vscodeApi.postMessage.mockClear();
    expect(() => protocol.latest("git.query")).toThrowError(/^The page has sent no git.query$/);
  });

  it("answer a request as the host does, before they return", () => {
    const stashes = { kind: "stashes", stashes: [] } as const;
    const ask = () => {
      rpcClient.call("git.query", { repo, query: { kind: "stashes" } }, settle);
      return protocol.latestQuery("stashes");
    };

    protocol.answerQuery(ask(), { ...stashes, stashes: [] });
    expect(settle).toHaveBeenLastCalledWith({ result: stashes, error: null });
    protocol.refuse(ask(), "no");
    expect(settle).toHaveBeenLastCalledWith({ result: null, error: { message: "no" } });
    protocol.refuse(ask(), "stopped", "cancelled");
    expect(settle).toHaveBeenLastCalledWith({
      result: null,
      error: { message: "stopped", code: "cancelled" }
    });
    expect(settle).toHaveBeenCalledTimes(3);
  });

  it("settle an action with an error's text, or with none", () => {
    const heard = vi.fn<(answer: RpcAnswer<"git.action">) => void>();
    for (const error of ["refused", null]) {
      rpcClient.call("git.action", { repo, action: { kind: "deleteTag", tagName: "v1" } }, heard);
      protocol.settle(protocol.latest("git.action"), error);
    }
    expect(heard.mock.calls).toEqual([
      [{ result: null, error: { message: "refused" } }],
      [{ result: null, error: null }]
    ]);
  });

  it("are typed with what each method takes", () => {
    expectTypeOf(protocol.latest<"git.commits">)
      .returns.toHaveProperty("params")
      .toEqualTypeOf<RpcMethodMap["git.commits"]["params"]>();
    expectTypeOf(protocol.paramsOf<"repo.open">).returns.toEqualTypeOf<{ repo: string }[]>();
    expectTypeOf(protocol.latestQuery<"lease">)
      .returns.toHaveProperty("params")
      .toHaveProperty("query")
      .toEqualTypeOf<{ kind: "lease"; remote: string; branch: string }>();
  });
});
