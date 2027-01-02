import type {
  BranchesRequest,
  BranchList,
  CommitDetailsResult,
  CommitPage,
  CommitsRequest,
  GitFileChange,
  RemoteSettings,
  RepositoryAction,
  RepositoryQuery,
  RepositoryQueryData
} from "@/backend/types";
import type { LocalizedStrings } from "@/strings/webview";

import type { HostFeatures, WebviewConfig } from "./config";
import type { GitRepo, RepoUpdate } from "./git.types";
import type { GitRepoState } from "./repo-state";

// The request-and-answer protocol between the page and its host, which is the extension, and
// every message between them. Nothing checks these shapes at run time; the types keep both ends
// in step.

/** The answer to `webview.initialize`: what the page needs to know before it shows anything. */
export type WebviewInitialize = {
  l10n: LocalizedStrings;
  /** The first display settings. */
  config: WebviewConfig;
  features: HostFeatures;
};

/** The answer to `repo.scan`: the workspace's repositories, sorted by path. */
export type ScanRepoResult = { repos: GitRepo[] };

/** Which repository a request concerns, by its root path. */
type InRepo = { repo: string };

/** One file of a commit, which paths name relative to the repository's root, with `/` separators. */
export type DiffRequest = InRepo & { commitHash: string } & Pick<
    GitFileChange,
    "oldFilePath" | "newFilePath" | "type"
  >;

/**
 * The history of `path`, relative to `repo` with `/` separators. With `lines`, only the commits
 * that changed those lines, counted from 1 in the file at `revision` or else at HEAD.
 */
export type FileHistoryRequest = InRepo & {
  path: string;
  lines?: { start: number; end: number };
  revision?: string;
};

/**
 * Every method the page may call, with what it sends and what a successful answer holds. A
 * method that needs no input takes `null`, which must be sent: the extension ignores a request
 * without a `params` key. Failures never arrive as a result, but as a failure response.
 */
export type RpcMethodMap = {
  /** Put the text on the clipboard; `false` when VS Code refused it. */
  "clipboard.copy": { params: string; result: boolean };
  "webview.initialize": { params: null; result: WebviewInitialize };
  /** Run VS Code's own `git.init`; `true` once it finishes, even when the user cancelled. */
  "git.init": { params: null; result: boolean };
  /** Run VS Code's own `git.clone`; `true` once it finishes, even when the user cancelled. */
  "git.clone": { params: null; result: boolean };
  /**
   * Ask for a folder and open it in this window. Opening one reloads the window, so only a
   * cancelled choice is answered, with `true`.
   */
  "folder.open": { params: null; result: boolean };
  "repo.scan": { params: null; result: ScanRepoResult };
  /** Open the Settings editor on this extension's settings. */
  "settings.open": { params: null; result: boolean };
  "docs.open": { params: null; result: boolean };
  "walkthrough.open": { params: null; result: boolean };
  /** Bring VS Code's Source Control view forward, where uncommitted changes are committed. */
  "scm.show": { params: null; result: boolean };
  /**
   * Show the Go to picker for the repository; `true` once it is open. The choice arrives later as
   * `view.reveal`, as the user may take longer than a request may wait.
   */
  "goTo.show": { params: { repo: string }; result: boolean };
  /** Open an `http` or `https` address in the browser; `false` when it was not opened. */
  "url.open": { params: string; result: boolean };

  /** The page has its first list of repositories and listens: what waited for it may be sent. */
  "page.ready": { params: null; result: null };
  /** Show `repo` from now on, which watches it. The answer is what is remembered about it. */
  "repo.open": { params: InRepo; result: GitRepoState };
  /** Remember the fields present in `state` about `repo`, keeping the others. */
  "repo.save": { params: InRepo & { state: Partial<GitRepoState> }; result: null };
  /** Open the diff of one file between a commit and its first parent. */
  "diff.open": { params: DiffRequest; result: null };

  "git.branches": { params: InRepo & BranchesRequest; result: BranchList };
  "git.commits": { params: InRepo & CommitsRequest; result: CommitPage };
  "git.commitDetails": { params: InRepo & { commitHash: string }; result: CommitDetailsResult };
  /** With a `branchName`, also the upstream and push remote of that local branch. */
  "git.remotes": { params: InRepo & { branchName: string | null }; result: RemoteSettings };
  "git.query": { params: InRepo & { query: RepositoryQuery }; result: RepositoryQueryData };
  /**
   * Run an action and answer once it has settled. One action at a time runs in a repository, and
   * any other meanwhile fails at once. It goes on when the page closes, unlike a read.
   */
  "git.action": { params: InRepo & { action: RepositoryAction }; result: null };
};

export type RpcMethod = keyof RpcMethodMap;

/** The side panes a notification may open. */
export type SidebarPane = "refs" | "workspace";

/** Every notification the extension may send the page unasked, with its payload. */
export type RpcNotificationMap = {
  /** Open this pane, once the page is ready for it. */
  "view.showPane": { pane: SidebarPane };
  /** Ask the extension to show the Go to picker for the selected repository. */
  "view.goTo": null;
  /**
   * Show this commit of this repository, chosen in the Go to picker or from a line of an editor,
   * and with `details` open its details.
   */
  "view.reveal": { repo: string; hash: string; details?: boolean };
  /** Offer this repository in the picker and select it. */
  "repo.select": GitRepo;
  /** Repositories may have appeared or gone: list them again. */
  "repo.rescan": null;
  /** Some `branchwise.*` setting changed. The payload is the whole new configuration. */
  "config.changed": WebviewConfig;
  "repo.updated": RepoUpdate;
  /** What is remembered about `repo` changed. Its `hiddenRemotes` overrule the page's own. */
  "repo.state": InRepo & { state: GitRepoState };
  /** Select the repository and open this history in it. */
  "view.history": FileHistoryRequest;
  /** Reload everything shown for the selected repository. */
  "view.refresh": null;
};

export type RpcNotificationName = keyof RpcNotificationMap;

// The two envelopes below are conditional on a bare type parameter, so they spread over a union
// of names. That also lets a message built for a generic name count as one of the full union.

/**
 * A notification as posted. `id` is unique within the extension's session and is otherwise
 * unused. The `message` key must be present, so a missing payload travels as `null`. Given a union
 * of names, this is the union of their notifications.
 */
export type RpcNotification<N extends RpcNotificationName = RpcNotificationName> =
  N extends RpcNotificationName
    ? { kind: "rpc.notify"; id: string; name: N; message: RpcNotificationMap[N] }
    : never;

/**
 * A call from the page. `id` is chosen by the page, unique per request, and comes back in the
 * response. Given a union of methods, this is the union of their requests, so checking `method`
 * narrows `params`.
 */
export type RpcRequest<M extends RpcMethod = RpcMethod> = M extends RpcMethod
  ? { kind: "rpc.request"; id: string; method: M; params: RpcMethodMap[M]["params"] }
  : never;

/** Stop the request with this `id`. It is answered all the same, or finishes despite this. */
export type RpcCancel = { kind: "rpc.cancel"; id: string };

/**
 * Why a request failed, in words the page can show, often Git's own. `code` tells apart the
 * failure that the page asked for with `rpc.cancel`.
 */
export type RpcError = { message: string; code?: "cancelled" };

/**
 * The one answer to a request, repeating its `id`. Unlike the request, this is not split by
 * method: for several methods, `result` may be any of their results.
 */
export type RpcResponse<M extends RpcMethod = RpcMethod> =
  | { kind: "rpc.response"; id: string; success: true; result: RpcMethodMap[M]["result"] }
  | { kind: "rpc.response"; id: string; success: false; error: RpcError };

/** Everything the page may post to its host. */
export type PageMessage = RpcRequest | RpcCancel;
