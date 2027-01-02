import { describe, expect, expectTypeOf, it } from "vitest";

import type {
  BranchList,
  CommitDetailsResult,
  CommitPage,
  RemoteSettings,
  RepositoryQueryData
} from "@/backend/types";
import type {
  DiffRequest,
  FileHistoryRequest,
  GitRepo,
  GitRepoState,
  PageMessage,
  RepoUpdate,
  RpcCancel,
  RpcMethod,
  RpcNotification,
  RpcNotificationMap,
  RpcNotificationName,
  RpcRequest,
  RpcResponse,
  ScanRepoResult,
  SidebarPane,
  WebviewInitialize
} from "@/types";

// These checks run when `tsc -p tests` compiles this file. Each line under `@ts-expect-error`
// has to be rejected, so a looser type breaks the type check rather than passing silently.

/** Hands `sample` back unchanged, once the compiler agrees that it is a `Shape`. */
function shaped<Shape>(sample: Shape): Shape {
  return sample;
}

/** What a request carries, or names, read after asking which method it is for. */
function carried(request: RpcRequest): string | null {
  switch (request.method) {
    case "clipboard.copy":
    case "url.open":
      return request.params;
    case "git.action":
      return request.params.action.kind;
    case "git.query":
      return request.params.query.kind;
    case "goTo.show":
    case "diff.open":
    case "repo.open":
    case "repo.save":
    case "git.branches":
    case "git.commits":
    case "git.commitDetails":
    case "git.remotes":
      return request.params.repo;
    default:
      return request.params satisfies null;
  }
}

/** The same read without asking first. Compiled, never called. */
function uncheckedText(request: RpcRequest) {
  // @ts-expect-error: only the clipboard and browser methods take a string.
  const text: string = request.params;
  return text;
}

const initCall = { kind: "rpc.request", id: "g", method: "git.init" } as const;
const clipboardAnswer = { kind: "rpc.response", id: "1" } as const;
const rescanNote = { kind: "rpc.notify", id: "x", name: "repo.rescan" } as const;

describe("requests", () => {
  it("narrow their parameters by method", () => {
    const copy = shaped<RpcRequest>({
      kind: "rpc.request",
      id: "c1",
      method: "clipboard.copy",
      params: "abc123"
    });
    const scan = shaped<RpcRequest>({
      kind: "rpc.request",
      id: "s1",
      method: "repo.scan",
      params: null
    });
    const remove = shaped<RpcRequest>({
      kind: "rpc.request",
      id: "a1",
      method: "git.action",
      params: { repo: "/r", action: { kind: "deleteTag", tagName: "v1" } }
    });

    expect([copy, scan, remove].map(carried)).toEqual(["abc123", null, "deleteTag"]);
    expect(uncheckedText).toBeTypeOf("function");
  });

  it("carry null for a method without parameters, never nothing", () => {
    const init = shaped<RpcRequest<"git.init">>({ ...initCall, params: null });
    // @ts-expect-error: undefined would vanish on the wire, and the extension ignores the request.
    shaped<RpcRequest<"git.init">>({ ...initCall, params: undefined });
    // @ts-expect-error: the key itself is required.
    shaped<RpcRequest<"git.init">>(initCall);
    // @ts-expect-error: parameters of another method do not fit.
    shaped<RpcRequest>({ ...initCall, params: "text" });

    expect(Object.hasOwn(init, "params")).toBe(true);
    expectTypeOf<RpcRequest<never>>().toBeNever();
  });

  it("name the repository of an action beside it, and are stopped by their id alone", () => {
    const params = { repo: "/r", action: { kind: "deleteTag", tagName: "v1" } } as const;
    const call = { kind: "rpc.request", id: "a", method: "git.action" } as const;
    const action = shaped<PageMessage>({ ...call, params });
    const cancel = shaped<PageMessage>({ kind: "rpc.cancel", id: "a" });
    // @ts-expect-error: an action is not itself the params.
    shaped<PageMessage>({ ...call, params: params.action });
    // @ts-expect-error: a cancel says which request it stops.
    shaped<PageMessage>({ kind: "rpc.cancel" });

    expect(cancel.id).toBe(action.id);
    expectTypeOf<PageMessage>().toEqualTypeOf<RpcRequest | RpcCancel>();
    expectTypeOf<RpcRequest<"diff.open">["params"]>().toEqualTypeOf<DiffRequest>();
  });
});

describe("responses", () => {
  it("are a success with the method's result or a failure with its text", () => {
    const done = shaped<RpcResponse<"clipboard.copy">>({
      ...clipboardAnswer,
      success: true,
      result: true
    });
    const failed = shaped<RpcResponse<"clipboard.copy">>({
      ...clipboardAnswer,
      success: false,
      error: { message: "x" }
    });
    const stopped = shaped<RpcResponse<"clipboard.copy">>({
      ...clipboardAnswer,
      success: false,
      error: { message: "x", code: "cancelled" }
    });
    // @ts-expect-error: the clipboard answers with a boolean.
    shaped<RpcResponse<"clipboard.copy">>({ ...clipboardAnswer, success: true, result: "yes" });
    // @ts-expect-error: a failure says why.
    shaped<RpcResponse<"clipboard.copy">>({ ...clipboardAnswer, success: false });
    // @ts-expect-error: a failure is an object, which can carry a code.
    shaped<RpcResponse<"clipboard.copy">>({ ...clipboardAnswer, success: false, error: "x" });
    // @ts-expect-error: being stopped is the only failure with a code of its own.
    shaped<RpcResponse>({ ...failed, error: { message: "x", code: "busy" } });

    expect([done, failed, stopped].map(({ success }) => success)).toEqual([true, false, false]);
    expectTypeOf<Extract<RpcResponse, { success: true }>["result"]>().toEqualTypeOf<
      | boolean
      | null
      | WebviewInitialize
      | ScanRepoResult
      | GitRepoState
      | BranchList
      | CommitPage
      | CommitDetailsResult
      | RemoteSettings
      | RepositoryQueryData
    >();
  });
});

describe("names", () => {
  it("are exactly the methods, notifications and panes the two sides handle", () => {
    expectTypeOf<RpcMethod>().toEqualTypeOf<
      | "clipboard.copy"
      | "webview.initialize"
      | "git.init"
      | "git.clone"
      | "folder.open"
      | "repo.scan"
      | "settings.open"
      | "docs.open"
      | "walkthrough.open"
      | "scm.show"
      | "goTo.show"
      | "url.open"
      | "page.ready"
      | "repo.open"
      | "repo.save"
      | "diff.open"
      | "git.branches"
      | "git.commits"
      | "git.commitDetails"
      | "git.remotes"
      | "git.query"
      | "git.action"
    >();
    expectTypeOf<RpcNotificationName>().toEqualTypeOf<
      | "view.showPane"
      | "view.goTo"
      | "view.reveal"
      | "repo.select"
      | "repo.rescan"
      | "config.changed"
      | "repo.updated"
      | "repo.state"
      | "view.history"
      | "view.refresh"
    >();
    expectTypeOf<SidebarPane>().toEqualTypeOf<"refs" | "workspace">();
  });

  it("give each answer record its own keys", () => {
    expectTypeOf<keyof WebviewInitialize>().toEqualTypeOf<"l10n" | "config" | "features">();
    expectTypeOf<keyof ScanRepoResult>().toEqualTypeOf<"repos">();
  });
});

describe("notifications", () => {
  it("pair every name with its own payload", () => {
    const rescan = shaped<RpcNotification>({ ...rescanNote, message: null });
    // @ts-expect-error: a rescan carries no path.
    shaped<RpcNotification>({ ...rescanNote, message: { path: "/a" } });
    // @ts-expect-error: the payload key is required even when it is null.
    shaped<RpcNotification>(rescanNote);

    expect(rescan.message).toBeNull();
    expectTypeOf<RpcNotification<never>>().toBeNever();
    expectTypeOf<RpcNotification<"repo.updated">["message"]>().toEqualTypeOf<RepoUpdate>();
    expectTypeOf<RpcNotification<"view.history">["message"]>().toEqualTypeOf<FileHistoryRequest>();
  });
});

describe("repository records", () => {
  it("need both a name and a path, and an update needs its path", () => {
    const repo = shaped<GitRepo>({ name: "app", path: "/work/app" });
    // @ts-expect-error: a repository without its path cannot be selected.
    shaped<GitRepo>({ name: "a" });
    // @ts-expect-error: nor can one without a name be listed.
    shaped<GitRepo>({ path: "/a" });
    // @ts-expect-error: an update names the repository that changed.
    shaped<RepoUpdate>({});

    expect(repo).toEqual({ name: "app", path: "/work/app" });
    expectTypeOf<RpcNotificationMap["repo.select"]>().toEqualTypeOf<GitRepo>();
    expectTypeOf<RpcNotificationMap["repo.updated"]>().toEqualTypeOf<RepoUpdate>();
  });
});
