import { computed, signal } from "@preact/signals";

import type {
  BulkSyncPlan,
  RepositoryAction,
  RepositoryQuery,
  RepositoryQueryData,
  SyncPlan,
  WorkspaceEntry
} from "@/backend/types";
import { sendRemoteAction } from "@/webview/lib/remote-actions";
import { requestPanelQuery, workspaceRevision } from "@/webview/lib/repository-actions";
import { selectedRepo } from "@/webview/lib/stores";

export type WorkspaceJob = {
  repo: string;
  state: "queued" | "running" | "done" | "error";
  error: string | null;
  plan: SyncPlan | null;
  planError: string | null;
};
export const workspaceJobs = signal<WorkspaceJob[]>([]);
export const workspaceBusy = computed(() =>
  workspaceJobs.value.some((job) => job.state === "queued" || job.state === "running")
);
let sequence = 0;

/**
 * Whether what happens in `repo` can show in the graph of `shown`: the same repository, one
 * inside it, such as a submodule, or one around it. A repository elsewhere changes nothing
 * there, and should it share its refs, as a linked worktree does, the watcher reports them.
 */
export function reaches(repo: string, shown: string | undefined): boolean {
  return (
    shown !== undefined &&
    (repo === shown || repo.startsWith(`${shown}/`) || shown.startsWith(`${repo}/`))
  );
}

/**
 * Work belongs to the captured repository, even when its dialog is hidden. The graph shown is
 * read again afterwards only when the work could change it: an action in each of a workspace's
 * repositories would otherwise read it once for every one of them. Work elsewhere has only what
 * lists the other repositories read again.
 */
export function backgroundAction(repo: string, action: RepositoryAction): Promise<string | null> {
  return new Promise((resolve) => {
    sendRemoteAction(
      { command: "repositoryAction", requestId: `workspace-action-${++sequence}`, action },
      repo,
      window.l10n.runningGitAction,
      {
        background: true,
        otherRepo: true,
        mutates: true,
        onComplete: (error) => {
          if (!reaches(repo, selectedRepo.value)) {
            workspaceRevision.value++;
          }
          resolve(error);
        }
      }
    );
  });
}
export function backgroundQuery(
  repo: string,
  query: RepositoryQuery
): Promise<{ data: RepositoryQueryData | null; error: string | null }> {
  return new Promise((resolve) => {
    requestPanelQuery(query, (data, error) => resolve({ data, error }), repo, true);
  });
}

/**
 * Where the refs of `entry` are kept, which is the same for every worktree of one repository. Of
 * two Git commands that update the same ref at the same time, one fails.
 */
export function sharedRefs(entry: WorkspaceEntry): string {
  return entry.common ?? entry.path;
}

/**
 * Run `work` in each repository, two repositories at a time to bound concurrent Git and network
 * work, and record each one's progress and outcome in `workspaceJobs`. Those that are worktrees
 * of one repository, going by the workspace's `entries`, take turns. Does nothing while another
 * workspace run is under way.
 */
async function runWorkspaceJobs(
  repos: string[],
  entries: readonly WorkspaceEntry[],
  work: (repo: string) => Promise<Partial<WorkspaceJob>>
) {
  if (workspaceBusy.value) {
    return;
  }
  const unique = [...new Set(repos)];
  const refsOf = new Map(entries.map((entry) => [entry.path, sharedRefs(entry)]));
  const queue = [...Map.groupBy(unique, (repo) => refsOf.get(repo) ?? repo).values()];
  workspaceJobs.value = unique.map((repo) => ({
    repo,
    state: "queued",
    error: null,
    plan: null,
    planError: null
  }));
  const update = (repo: string, patch: Partial<WorkspaceJob>) => {
    workspaceJobs.value = workspaceJobs.value.map((job) =>
      job.repo === repo ? Object.assign({}, job, patch) : job
    );
  };
  async function worker() {
    for (let group = queue.shift(); group !== undefined; group = queue.shift()) {
      for (const repo of group) {
        update(repo, { state: "running" });
        // Each repository's steps run one after another.
        // eslint-disable-next-line no-await-in-loop
        update(repo, await work(repo));
      }
    }
  }
  await Promise.all([worker(), worker()]);
}

/** Fetch every remote of `repos`, which are among the workspace's `entries`. */
export function fetchWorkspace(repos: string[], entries: readonly WorkspaceEntry[] = []) {
  return runWorkspaceJobs(repos, entries, async (repo) => {
    const error = await backgroundAction(repo, { kind: "fetch", remote: null });
    if (error) {
      return { state: "error", error };
    }
    const result = await backgroundQuery(repo, { kind: "upstreamPlan" });
    return {
      state: "done",
      plan: result.data?.kind === "upstreamPlan" ? result.data.plan : null,
      planError: result.error
    };
  });
}

/**
 * Run the reviewed syncs of each repository's pull or push plan. Each is the action a single
 * reviewed sync runs, never forced, which checks the branch and its upstream again first; the
 * first that fails stops the rest of that repository. `entries` lists the workspace.
 */
export function syncWorkspace(
  plans: ReadonlyArray<{ repo: string; plan: BulkSyncPlan }>,
  entries: readonly WorkspaceEntry[]
) {
  const byRepo = new Map(plans.map(({ repo, plan }) => [repo, plan]));
  return runWorkspaceJobs([...byRepo.keys()], entries, async (repo) => {
    const bulk = byRepo.get(repo)!;
    for (const plan of bulk.syncs) {
      // eslint-disable-next-line no-await-in-loop
      const error = await backgroundAction(repo, {
        kind: "sync",
        operation: bulk.operation,
        plan,
        force: false,
        setUpstream: false
      });
      if (error) {
        return { state: "error", error };
      }
    }
    return { state: "done" };
  });
}
