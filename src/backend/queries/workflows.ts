import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit, StatusResult } from "simple-git";

import { gitClientFactory } from "@/backend/gitClient";
import { compareCommits, loadComparison, loadHistory } from "@/backend/queries/history";
import { loadOperationKind, loadWorktrees } from "@/backend/queries/repository";
import { submoduleLinks } from "@/backend/queries/workspace";
import { loadHeldBranches } from "@/backend/queries/worktrees";
import type {
  BulkSkipReason,
  BulkSyncPlan,
  CleanupPlan,
  FastForwardPlan,
  SubmodulePlan,
  SyncPlan,
  SyncTips
} from "@/backend/types";
import { headBranchName } from "@/backend/utils/refs";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { requireBranchName, requireRemote, resolveCommit } from "@/backend/utils/validation";

export async function loadSubmodulePlan(
  git: SimpleGit,
  file: string,
  binary: string,
  signal?: AbortSignal
): Promise<SubmodulePlan> {
  const link = (await submoduleLinks(git)).find((entry) => entry.path === file);
  if (!link) {
    throw new Error(
      l10n.t("This submodule pointer changed or is conflicted. Refresh the workspace.")
    );
  }
  const root = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const child = normalizeRepoPath(path.join(root, link.path));
  const childGit = gitClientFactory(child, binary, signal).getInstance();
  if (
    normalizeRepoPath((await childGit.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "")) !==
    child
  ) {
    throw new Error(l10n.t("Initialize the submodule before inspecting its commits."));
  }
  return {
    path: file,
    child,
    recorded: link.recorded,
    committed: link.committed,
    parentHead: await resolveCommit(git, "HEAD").catch(() => null),
    head: await resolveCommit(childGit, "HEAD")
  };
}

export async function submoduleComparison(
  git: SimpleGit,
  file: string,
  staged: boolean,
  binary: string,
  signal?: AbortSignal
) {
  const plan = await loadSubmodulePlan(git, file, binary, signal);
  const left = staged ? plan.committed : plan.recorded;
  const right = staged ? plan.recorded : plan.head;
  const comparison =
    left === null
      ? null
      : await loadComparison(
          gitClientFactory(plan.child, binary, signal).getInstance(),
          left,
          right,
          false
        );
  return { plan, comparison };
}

// A remote name can contain slashes. A fetch mapping can also store remote heads
// under different names locally. Ask Git for both ends instead of splitting a path.
const SYNC_REF = [
  "%(refname)",
  "%(objectname)",
  "%(upstream)",
  "%(upstream:remotename)",
  "%(upstream:remoteref)"
].join("%00");

function syncBranch(line: string) {
  const [ref = "", local = "", tracking = "", remote = "", source = "", track = "", head] =
    line.split("\0");
  const remoteBranch = source.startsWith("refs/heads/") ? source.slice("refs/heads/".length) : "";
  return {
    name: ref.slice("refs/heads/".length),
    local,
    remote,
    remoteBranch,
    current: head === "*",
    upstream: tracking.startsWith("refs/remotes/") && remoteBranch && remote ? tracking : "",
    ahead: Number(track.match(/ahead (\d+)/)?.[1] ?? 0),
    behind: Number(track.match(/behind (\d+)/)?.[1] ?? 0)
  };
}

/** Read the tips independently of the preview. Never trust counts or identities from the page. */
export async function loadSyncTips(
  git: SimpleGit,
  branch: string,
  target?: Pick<SyncTips, "remote" | "remoteBranch">
): Promise<SyncTips> {
  await requireBranchName(git, branch);
  const ref = `refs/heads/${branch}`;
  const output = await git.raw(["for-each-ref", `--format=${SYNC_REF}`, ref]);
  const row = output.split("\n").find((line) => line.startsWith(ref + "\0"));
  if (row === undefined) {
    throw new Error(l10n.t("The branch changed. Refresh the graph and try again."));
  }
  const local = syncBranch(row);
  if (target === undefined && !local.upstream) {
    throw new Error(l10n.t("Configure a remote upstream for the current branch first."));
  }
  const { remote, remoteBranch } = target ?? local;
  await Promise.all([requireRemote(git, remote), requireBranchName(git, remoteBranch)]);
  const tracking =
    local.upstream && remote === local.remote && remoteBranch === local.remoteBranch
      ? local.upstream
      : `refs/remotes/${remote}/${remoteBranch}`;
  const remoteHead = await resolveCommit(git, tracking).catch(() => null);
  const tips: SyncTips = { branch, remote, remoteBranch, local: local.local, remoteHead };
  if (target === undefined) {
    tips.followsUpstream = true;
  }
  return tips;
}

/** Only an individual review needs a page of commits from each side. */
async function withSyncHistory(git: SimpleGit, tips: SyncTips): Promise<SyncPlan> {
  const { local, remoteHead } = tips;
  const [incoming, outgoing, counts] =
    remoteHead === null
      ? [
          { entries: [], more: false },
          await loadHistory(
            git,
            {
              text: "",
              author: "",
              since: "",
              until: "",
              path: "",
              revision: local,
              follow: false
            },
            0
          ),
          `${(await git.raw(["rev-list", "--count", local])).trim()} 0`
        ]
      : await Promise.all([
          compareCommits(git, local, remoteHead, "right", 0),
          compareCommits(git, local, remoteHead, "left", 0),
          git.raw(["rev-list", "--left-right", "--count", `${local}...${remoteHead}`])
        ]);
  const [ahead = 0, behind = 0] = counts.trim().split(/\s+/).map(Number);
  return {
    ...tips,
    incoming,
    outgoing,
    ahead,
    behind,
    canFastForward: remoteHead !== null && ahead === 0
  };
}

export async function loadSyncPlan(
  git: SimpleGit,
  branch: string,
  remote: string,
  remoteBranch: string
) {
  return withSyncHistory(git, await loadSyncTips(git, branch, { remote, remoteBranch }));
}

export async function loadUpstreamPlan(git: SimpleGit) {
  const branch = await headBranchName(git);
  return withSyncHistory(git, await loadSyncTips(git, branch));
}

/**
 * Whether anything but untracked files has uncommitted changes, which stops a fast-forward. Git
 * itself keeps one from replacing an untracked file, and the others have nothing to do with it.
 * The untracked files are left out here rather than by `git status --untracked-files=no`, since
 * that also hides those inside a submodule, which a file taking its place would delete.
 */
export function hasTrackedChanges(status: StatusResult) {
  return status.files.some((file) => file.index !== "?");
}

/**
 * What a pull or push across the workspace would do here, and what it leaves alone and why.
 * Nothing is forced and nothing merges: a pull only fast-forwards the checked-out branch, without
 * uncommitted changes to tracked files, to the upstream already fetched; a push only sends the
 * branches whose remote upstream they are strictly ahead of, and none to a shared branch with
 * another name. A merge, rebase, pick or bisect stopped partway skips the whole repository.
 */
export async function loadBulkSyncPlan(
  git: SimpleGit,
  operation: "pull" | "push"
): Promise<BulkSyncPlan> {
  // The bulk review shows counts and branch names only. Read the upstream and both
  // object IDs together. The action still rechecks each pair before writing anything.
  const [status, stopped, refs] = await Promise.all([
    // A push uses committed tips only. Even a status without untracked files can
    // visit every submodule, so get the checked-out branch from the ref listing.
    operation === "pull" ? git.status() : null,
    loadOperationKind(git),
    git.raw([
      "for-each-ref",
      `--format=${SYNC_REF}%00%(upstream:track)%00%(HEAD)%00%(symref)`,
      "refs/heads/",
      "refs/remotes/"
    ])
  ]);
  const plan: BulkSyncPlan = { operation, syncs: [], skipped: [] };
  const skip = (branch: string, reason: BulkSkipReason) => {
    plan.skipped.push({ branch, reason });
    return plan;
  };
  const tips = new Map<string, string>();
  /** The remotes' default branches, by their remote-tracking refs. */
  const defaults = new Set<string>();
  const branches: ReturnType<typeof syncBranch>[] = [];
  for (const line of refs.split("\n")) {
    if (line.startsWith("refs/heads/")) {
      branches.push(syncBranch(line));
    } else if (line.startsWith("refs/remotes/")) {
      const fields = line.split("\0");
      tips.set(fields[0]!, fields[1]!);
      if (fields[0]!.endsWith("/HEAD") && fields[7]) {
        defaults.add(fields[7]);
      }
    }
  }
  const here = branches.find((branch) => branch.current);
  // An unborn branch has no ref yet. A detached checkout has no name.
  const current = here?.name ?? (await headBranchName(git));
  if (stopped !== null) {
    return skip(current, "operation");
  }
  function include(branch: (typeof branches)[number], remoteHead: string) {
    const { name, local, remote, remoteBranch, ahead, behind } = branch;
    plan.syncs.push({
      branch: name,
      followsUpstream: true,
      local,
      remote,
      remoteBranch,
      remoteHead,
      ahead,
      behind,
      canFastForward: ahead === 0
    });
    return plan;
  }
  if (status !== null) {
    if (hasTrackedChanges(status)) {
      return skip(current, "uncommitted");
    }
    if (current === "") {
      return skip("", "detached");
    }
    if (!here?.upstream) {
      return skip(current, "noUpstream");
    }
    const remoteHead = tips.get(here.upstream);
    if (remoteHead === undefined) {
      return skip(current, "upstreamGone");
    }
    if (!here.behind) {
      return skip(current, "upToDate");
    }
    if (here.ahead) {
      return skip(current, "diverged");
    }
    return include(here, remoteHead);
  }
  if (current !== "" && here !== undefined && !here.upstream) {
    skip(current, "noUpstream");
  }
  const followers = Map.groupBy(branches, (branch) => branch.upstream);
  /**
   * Whether the branch follows a remote branch that is not its own, as one does that was started
   * with `git checkout -b feature origin/main`. A plain `git push` refuses to send it there. A
   * branch that is merely published under another name has that remote branch to itself.
   */
  const followsShared = ({ name, remoteBranch, upstream }: (typeof branches)[number]) =>
    name !== remoteBranch &&
    (defaults.has(upstream) ||
      ["main", "master"].includes(remoteBranch) ||
      followers.get(upstream)!.length > 1);
  for (const branch of branches) {
    if (!branch.upstream) {
      continue;
    }
    const remoteHead = tips.get(branch.upstream);
    if (remoteHead === undefined) {
      skip(branch.name, "upstreamGone");
    } else if (branch.ahead && branch.behind) {
      skip(branch.name, "diverged");
    } else if (branch.ahead && followsShared(branch)) {
      skip(branch.name, "sharedUpstream");
    } else if (branch.ahead) {
      include(branch, remoteHead);
    }
  }
  if (plan.syncs.length === 0 && plan.skipped.length === 0) {
    skip(current, branches.some((branch) => branch.upstream) ? "upToDate" : "noUpstream");
  }
  return plan;
}

export async function loadCleanupPlan(git: SimpleGit): Promise<CleanupPlan> {
  const base = await resolveCommit(git, "HEAD");
  const [worktrees, held, refs, defaults] = await Promise.all([
    loadWorktrees(git),
    loadHeldBranches(git),
    git.raw([
      "for-each-ref",
      "--merged=" + base,
      "--format=%(refname:lstrip=2)%00%(objectname)%00%(symref)",
      "refs/heads/"
    ]),
    git.raw(["for-each-ref", "--format=%(symref)", "refs/remotes/"])
  ]);
  const protectedBranches = new Set([
    "main",
    "master",
    ...worktrees.map((item) => item.branch),
    ...held.here,
    ...held.elsewhere
  ]);
  const remotes = await git.getRemotes();
  for (const ref of defaults.trim().split("\n")) {
    const remote = remotes
      .map((item) => `refs/remotes/${item.name}/`)
      .filter((prefix) => ref.startsWith(prefix))
      .toSorted((a, b) => b.length - a.length)[0];
    if (remote) {
      protectedBranches.add(ref.slice(remote.length));
    }
  }
  return {
    base,
    branches: refs
      .trim()
      .split("\n")
      .filter(Boolean)
      .flatMap((line) => {
        const [name = "", hash = "", target = ""] = line.split("\0");
        // Deleting a symbolic ref with `git update-ref` deletes the branch it points to.
        return protectedBranches.has(name) || target !== "" ? [] : [{ name, hash }];
      })
  };
}

/**
 * The local branches whose upstream has commits they lack, split into those that can move
 * forward to their upstream and those that cannot: a branch with commits of its own has
 * diverged, a branch that another worktree has checked out, or returns to after a rebase or
 * bisect, would change under that worktree, and the branch checked out here moves only without
 * uncommitted changes to tracked files.
 */
export async function loadFastForwardPlan(git: SimpleGit): Promise<FastForwardPlan> {
  const [branches, refs, worktrees, held, status] = await Promise.all([
    git.raw([
      "for-each-ref",
      "--format=%(refname:lstrip=2)%00%(objectname)%00%(upstream)%00%(upstream:short)%00%(upstream:track)%00%(symref)",
      "refs/heads/"
    ]),
    git.raw([
      "for-each-ref",
      "--format=%(refname)%00%(objectname)",
      "refs/heads/",
      "refs/remotes/"
    ]),
    loadWorktrees(git),
    loadHeldBranches(git),
    git.status()
  ]);
  const hashOf = new Map(
    refs
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\0") as [string, string])
  );
  const here = status.detached ? "" : (status.current ?? "");
  const elsewhere = new Set(
    [...worktrees.map((worktree) => worktree.branch), ...held.elsewhere].filter(
      (branch) => branch !== "" && branch !== here
    )
  );
  const plan: FastForwardPlan = { branches: [], skipped: [] };
  for (const line of branches.split("\n").filter(Boolean)) {
    const [name = "", from = "", upstreamRef = "", upstream = "", track = "", target = ""] =
      line.split("\0");
    const to = hashOf.get(upstreamRef);
    const behind = Number(track.match(/behind (\d+)/)?.[1] ?? 0);
    // Moving a symbolic ref with `git update-ref` moves the branch it points to, checked out or not.
    if (to === undefined || behind === 0 || target !== "") {
      continue;
    }
    if (/ahead \d+/.test(track)) {
      plan.skipped.push({ name, upstream, reason: "diverged" });
    } else if (elsewhere.has(name)) {
      plan.skipped.push({ name, upstream, reason: "worktree" });
    } else if (name === here && hasTrackedChanges(status)) {
      plan.skipped.push({ name, upstream, reason: "uncommitted" });
    } else {
      plan.branches.push({ name, upstream, from, to, behind, current: name === here });
    }
  }
  return plan;
}
