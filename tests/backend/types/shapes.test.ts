import { describe, expect, it } from "vitest";

import type * as Types from "@/backend/types";
import type {
  ActionPayload,
  BranchesRequest,
  BranchList,
  CommitDetailsResult,
  CommitPage,
  CommitsRequest,
  DateType,
  GitCommitNode,
  GitFileChangeType,
  GitLogEntry,
  GitRef,
  GitResetMode,
  RefAction,
  RemoteSettings,
  RepositoryAction,
  RepositoryQuery
} from "@/backend/types";
import type { RpcMethodMap, RpcRequest, RpcResponse } from "@/types";

// Each sample below compiles only when it fits the type named with it. A line marked
// `@ts-expect-error` must fail to compile, so `pnpm typecheck` fails if the shapes loosen.

/** Returns `value` once the compiler accepts it as a `T`. */
const fits = <T>(value: T) => value;

const repo = "/work/tree";
const sha = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";

describe("actions", () => {
  it("leave the repository and the request id to the request", () => {
    const addTag = fits<RepositoryAction>({
      kind: "addTag",
      tagName: "v1",
      commitHash: sha,
      lightweight: true,
      message: ""
    });
    const fetch = { kind: "fetchRemote", remote: null, prune: false } as const;
    fits<RepositoryAction>(fetch);
    // @ts-expect-error: the id belongs to the request.
    fits<RepositoryAction>({ kind: "fetchRemote", remote: null, prune: false, requestId: "f" });
    // @ts-expect-error: and so does the repository.
    fits<RepositoryAction>({ kind: "deleteTag", tagName: "v1", repo });

    const call = { kind: "rpc.request", method: "git.action" } as const;
    const open = { kind: "openWorktree", path: repo } as const;
    fits<RpcRequest<"git.action">>({ ...call, id: "w", params: { repo, action: open } });
    // @ts-expect-error: every action is correlated.
    fits<RpcRequest<"git.action">>({ ...call, params: { repo, action: fetch } });
    // @ts-expect-error: and names its repository.
    fits<RpcRequest<"git.action">>({ ...call, id: "w", params: { action: open } });

    expect([addTag.kind, fetch.kind]).toEqual(["addTag", "fetchRemote"]);
  });

  it("let optional fields be left out but never set to undefined", () => {
    const checkout = { kind: "checkoutBranch", branchName: "b", remoteBranch: null } as const;
    const local = fits<RepositoryAction>(checkout);
    // @ts-expect-error: `fetch` is a boolean when present.
    fits<RepositoryAction>({ ...checkout, fetch: undefined });

    expect(Object.keys(local)).not.toContain("fetch");
  });

  it("give each backend function its own fields only", () => {
    const checkout = fits<ActionPayload<"checkoutBranch">>({ branchName: "b", remoteBranch: null });
    const tagPush = fits<ActionPayload<"pushTag">>({ tagName: "v1", remote: "o" });
    // @ts-expect-error: a fetch says whether it prunes.
    fits<ActionPayload<"fetchRemote">>({ remote: null });
    // @ts-expect-error: no backend function takes a request id.
    fits<ActionPayload<"fetchRemote">>({ remote: null, prune: false, requestId: "x" });
    const tag = { tagName: "v1", commitHash: sha, lightweight: false, message: "" } as const;
    // @ts-expect-error: not even one that talks to no remote.
    fits<ActionPayload<"addTag">>({ ...tag, requestId: "x" });
    // @ts-expect-error: the repository is not part of a payload.
    fits<ActionPayload<"deleteTag">>({ tagName: "v1", repo });
    // @ts-expect-error: only the actions on refs have payloads.
    const stash: ActionPayload<"stash"> | null = null;

    const reset = { kind: "resetToCommit", commitHash: sha, resetMode: "hard" } as const;
    const action: Extract<RepositoryAction, { kind: "resetToCommit" }> = reset;
    const payload: ActionPayload<"resetToCommit"> = action;

    expect([checkout.remoteBranch, tagPush.remote, stash]).toEqual([null, "o", null]);
    expect(payload.resetMode).toBe("hard");
  });

  it("include the 14 on refs, and no query", () => {
    const kinds: Record<RefAction["kind"], true> = {
      addTag: true,
      deleteTag: true,
      pushTag: true,
      createBranch: true,
      deleteBranch: true,
      renameBranch: true,
      checkoutBranch: true,
      checkoutCommit: true,
      cherrypickCommit: true,
      revertCommit: true,
      resetToCommit: true,
      mergeBranch: true,
      mergeCommit: true,
      fetchRemote: true
    };
    const extra: Record<RefAction["kind"], true> = {
      ...kinds,
      // @ts-expect-error: there is no 15th kind.
      stashChanges: true
    };
    fits<RepositoryQuery>({ kind: "state" });
    // @ts-expect-error: queries are not actions.
    fits<RepositoryAction>({ kind: "state" });

    expect(Object.keys(kinds)).toHaveLength(14);
    expect(Object.keys(extra)).toHaveLength(15);
  });

  it("are answered with null, or with why they failed", () => {
    const answer = { kind: "rpc.response", id: "a" } as const;
    const done = fits<RpcResponse<"git.action">>({ ...answer, success: true, result: null });
    const error = { message: "tag exists" };
    const failed = fits<RpcResponse<"git.action">>({ ...answer, success: false, error });
    // @ts-expect-error: a failure gives its reason.
    fits<RpcResponse<"git.action">>({ ...answer, success: false });
    // @ts-expect-error: an absent code is spelt by leaving the key out.
    fits<RpcResponse>({ ...answer, success: false, error: { ...error, code: undefined } });
    // @ts-expect-error: the status of old is no result.
    fits<RpcResponse<"git.action">>({ ...answer, success: true, result: "tag exists" });

    expect([done.success, failed.success]).toEqual([true, false]);
  });
});

describe("Git records", () => {
  it("close each literal set", () => {
    const changes: GitFileChangeType[] = ["A", "M", "D", "R"];
    const labels: GitRef["type"][] = ["head", "tag", "remote"];
    const dates: DateType[] = ["Author Date", "Commit Date"];
    const modes: GitResetMode[] = ["soft", "mixed", "hard"];
    // @ts-expect-error: type changes are reported as "M".
    const typeChange: GitFileChangeType = "T";
    // @ts-expect-error: copies are never reported.
    const copy: GitFileChangeType = "C";
    // @ts-expect-error: a local branch label is "head".
    const branch: GitRef["type"] = "branch";
    // @ts-expect-error: the setting holds the display phrase.
    const author: DateType = "author";
    // @ts-expect-error: only the three reset strengths exist.
    const keep: GitResetMode = "keep";

    expect([changes, labels, dates, modes].map((set) => set.length)).toEqual([4, 3, 2, 3]);
    expect([typeChange, copy, branch, author, keep]).toHaveLength(5);
  });

  it("make a graph row from a log entry and its labels", () => {
    const entry: GitLogEntry = {
      hash: sha,
      parentHashes: [],
      author: "Ada",
      email: "ada@example.test",
      date: 1_700_000_000,
      message: "Initial"
    };
    const row: GitCommitNode = { ...entry, refs: [{ hash: sha, name: "main", type: "head" }] };
    const back: GitLogEntry = row;
    const bare: GitCommitNode = { ...entry, refs: [] };
    // @ts-expect-error: a row always lists its labels, even when there are none.
    const unlabelled: GitCommitNode = entry;

    expect(back.hash).toBe(bare.hash);
    expect(unlabelled).toBe(entry);
  });

  it("no longer exports the unused GitRefData", () => {
    // @ts-expect-error: nothing produced or read it, so it was dropped.
    const dropped: Types.GitRefData | null = null;

    expect(dropped).toBeNull();
  });
});

describe("queries", () => {
  it("are correlated, and name their repository", () => {
    const call = { kind: "rpc.request", method: "git.commitDetails" } as const;
    const params = { repo, commitHash: sha };
    const request = fits<RpcRequest<"git.commitDetails">>({ ...call, id: "d", params });
    // @ts-expect-error: a details read is always correlated.
    fits<RpcRequest<"git.commitDetails">>({ ...call, params });
    // @ts-expect-error: and says where to read.
    fits<RpcRequest<"git.commitDetails">>({ ...call, id: "d", params: { commitHash: sha } });
    const answer = {
      kind: "rpc.response",
      success: true,
      result: { commitDetails: null }
    } as const;
    fits<RpcResponse<"git.commitDetails">>({ ...answer, id: "d" });
    // @ts-expect-error: the answer names its request.
    fits<RpcResponse<"git.commitDetails">>(answer);

    expect(request.params).toEqual(params);
  });

  it("answer with what was read, and echo nothing of the request", () => {
    const details = fits<CommitDetailsResult>({ commitDetails: null });
    // @ts-expect-error: the id is in the envelope.
    fits<CommitDetailsResult>({ commitDetails: null, requestId: "d" });
    const list = fits<BranchList>({ branches: ["main"], head: "main" });
    // @ts-expect-error: the page knows which repository it asked about.
    fits<BranchList>({ branches: [], head: null, repo });
    const page = { commits: [], head: null, moreCommitsAvailable: false, uncommittedChanges: 0 };
    fits<CommitPage>(page);
    // @ts-expect-error: and which branch.
    fits<CommitPage>({ ...page, branchName: "main" });

    const answers: [
      RpcMethodMap["git.commitDetails"]["result"],
      RpcMethodMap["git.branches"]["result"],
      RpcMethodMap["git.commits"]["result"]
    ] = [details, list, page];
    expect(answers).toHaveLength(3);
  });

  it("leave out the choices that hide nothing", () => {
    const scope = fits<BranchesRequest>({ showRemoteBranches: true });
    // @ts-expect-error: a request that hides no remote has no such key.
    fits<BranchesRequest>({ showRemoteBranches: true, hiddenRemotes: undefined });
    const commits = fits<CommitsRequest>({ ...scope, branchName: "", maxCommits: 300 });
    // @ts-expect-error: nor one without a chosen branch.
    fits<CommitsRequest>({ ...commits, shownBranch: undefined });

    expect(Object.keys(commits)).toEqual(["showRemoteBranches", "branchName", "maxCommits"]);
  });

  it("give remote settings and repository data as they are, without a status", () => {
    const origin = { remote: "origin", branchName: "main" };
    const settings = fits<RemoteSettings>({
      remotes: ["origin"],
      upstream: origin,
      pushRemote: "origin"
    });
    const answer: RpcMethodMap["git.remotes"]["result"] = settings;
    // @ts-expect-error: a failed read answers with an error instead.
    fits<RemoteSettings>({ remotes: [], upstream: null, pushRemote: null, status: "gone" });
    // @ts-expect-error: and so never with empty data.
    const data: RpcMethodMap["git.query"]["result"] = null;

    expect([answer.pushRemote, data]).toEqual(["origin", null]);
  });
});
