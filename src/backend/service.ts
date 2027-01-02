import * as l10n from "@vscode/l10n";

import { runRepositoryAction, type RepositoryEffect } from "@/backend/actions/repository";
import { recordedAction } from "@/backend/actions/safetyNet";
import { createGit } from "@/backend/gitClient";
import { createBranchReader } from "@/backend/queries/branchRefs";
import { commitDetails } from "@/backend/queries/commitDetails";
import { loadBranches } from "@/backend/queries/loadBranches";
import { loadCommits } from "@/backend/queries/loadCommits";
import { loadRemotes } from "@/backend/queries/loadRemotes";
import { repositoryQuery } from "@/backend/queries/repository";
import { createWorkspaceStatus } from "@/backend/queries/workspace";
import type { RepoManager } from "@/backend/repoManager";
import type { RpcHandlers } from "@/backend/rpcServer";
import type {
  DateType,
  RepositoryAction,
  RepositoryQuery,
  RepositoryState,
  SafetyRecord
} from "@/backend/types";
import { isRepoWithinPath } from "@/backend/utils/repoPath";
import { remoteForRef } from "@/shared/remotes";
import { onlyLooks } from "@/shared/viewActions";
import type { RpcNotificationMap, RpcNotificationName } from "@/types";

/** What an action did: what it produced to look at, and what the Safety Net kept of it. */
export type ActionOutcome = { effect: RepositoryEffect; record: SafetyRecord | null };

/** The editor around the page, or whatever else shows it. */
export type ServiceHost = {
  /** Read when a request needs them, so that a changed setting applies to the next one. */
  config: {
    gitPath(): string;
    dateType(): DateType;
    showSignatures(): boolean;
    showUncommittedChanges(): boolean;
  };
  repoManager: RepoManager;
  /** Refuse every action that changes a repository. */
  readOnly?: boolean;
  /** The repositories of the workspace, for the Workspace pane. */
  listRepos(): Promise<string[]>;
  notify<N extends RpcNotificationName>(name: N, message: RpcNotificationMap[N]): void;
  /** The page reads the graph of `repo`. */
  onShow?(repo: string): void;
  /** One of the reads that a refresh starts over has begun. The result is called as it ends. */
  onRead?(): () => void;
  /** An action holds `repo` from here to `onRelease`, and its writes are its own business. */
  onHold?(repo: string): void;
  onRelease?(repo: string): void;
  /** Called with the repository held, before the action runs. Throws to refuse it. */
  beforeAction?(repo: string, action: RepositoryAction): void;
  /** Show what an action produced, with the repository still held. */
  showEffect?(repo: string, action: RepositoryAction, effect: RepositoryEffect): Promise<void>;
  /** An action succeeded, and the repository is free again. */
  onDone?(repo: string, outcome: ActionOutcome): void;
};

/** Repository actions that may change the repositories below theirs as well. */
const WHOLE_TREE = new Set<RepositoryAction["kind"]>(["submodule", "submodulePointer"]);

/** A repository an exclusive action is changing. */
type Hold = { repo: string; wholeTree: boolean };

// Actions outlive their page. Every service must see their holds until the action settles,
// including one made for a page opened while an old page's push or rebase is still running.
const held = new Set<Hold>();

/** Whether two spellings of a repository path, such as `/repo` and `/repo/`, name one folder. */
function sameRepository(a: string, b: string) {
  return isRepoWithinPath(a, b) && isRepoWithinPath(b, a);
}

function isHeld(repo: string) {
  return [...held].some((hold) => sameRepository(hold.repo, repo));
}

/**
 * Hold `repo` for an exclusive action. Refused while another holds the same repository, or one
 * that holds its whole tree is above `repo`. A whole-tree action also waits for every busy
 * repository below its own.
 */
function take(repo: string, wholeTree: boolean): Hold {
  const blocked = [...held].some(
    (hold) =>
      sameRepository(hold.repo, repo) ||
      (hold.wholeTree && isRepoWithinPath(repo, hold.repo)) ||
      (wholeTree && isRepoWithinPath(hold.repo, repo))
  );
  if (blocked) {
    throw new Error(
      l10n.t("Another Git operation is running in this repository. Wait for it to finish.")
    );
  }
  const hold = { repo, wholeTree };
  held.add(hold);
  return hold;
}

/**
 * Everything Branchwise does with Git for one page, and what it remembers about repositories for
 * it. Actions are serialized per repository. Nothing here knows which editor the page is in.
 */
export function createGitService(host: ServiceHost) {
  const { config, repoManager } = host;
  /** Each repository's last workspace status, so a listing can read only the selected one again. */
  const workspaceStatus = createWorkspaceStatus();
  const readBranches = createBranchReader();

  function clientFor(repo: string, signal?: AbortSignal) {
    return createGit(repo, config.gitPath(), signal);
  }

  /* Hidden remotes */

  /** Save `names` as the hidden remotes of `repo`, and tell the page if the record changed. */
  function publishHiddenRemotes(repo: string, names: string[]) {
    const state = repoManager.updateHiddenRemotes(repo, names);
    if (state !== undefined) {
      host.notify("repo.state", { repo, state });
    }
  }

  /** A hidden remote stays hidden under its new name, and is forgotten once removed. */
  function followRemoteChange(repo: string, action: RepositoryAction) {
    if (action.kind !== "renameRemote" && action.kind !== "removeRemote") {
      return;
    }
    const hidden = repoManager.get(repo)?.hiddenRemotes ?? [];
    publishHiddenRemotes(
      repo,
      action.kind === "removeRemote"
        ? hidden.filter((name) => name !== action.name)
        : hidden.map((name) => (name === action.name ? action.newName : name))
    );
  }

  /**
   * Drop hidden remotes that no longer exist, such as one renamed outside Branchwise. A remote
   * that is gone from the configuration but still has remote-tracking refs stays hidden.
   */
  function reconcileHiddenRemotes(repo: string, state: RepositoryState) {
    const hidden = repoManager.get(repo)?.hiddenRemotes ?? [];
    const configured = state.remotes.map((remote) => remote.name);
    const withRefs = new Set(state.remoteBranches.map((ref) => remoteForRef(ref.name, configured)));
    publishHiddenRemotes(
      repo,
      hidden.filter((name) => configured.includes(name) || withRefs.has(name))
    );
  }

  /* Reads */

  /** Run a read that a refresh starts over. */
  async function refreshRead<T>(read: () => Promise<T>): Promise<T> {
    const ended = host.onRead?.();
    try {
      return await read();
    } finally {
      ended?.();
    }
  }

  /** The workspace's repositories, with the one the page asks from first when it is not listed. */
  async function workspaceRepos(current: string) {
    await repoManager.pruneMissing();
    const listed = await host.listRepos();
    return listed.includes(current) ? listed : [current, ...listed];
  }

  async function runQuery(repo: string, query: RepositoryQuery, signal: AbortSignal) {
    const git = clientFor(repo, signal);
    return repositoryQuery(git, query, {
      repos: query.kind === "workspace" ? await workspaceRepos(repo) : [],
      status: workspaceStatus,
      branches: readBranches,
      selected: repo,
      // The rows of a history show the same date as the graph's.
      ...(query.kind === "history" ? { dateType: config.dateType() } : {})
    });
  }

  /** Read the repository's state, which also shows which hidden remotes are gone. */
  async function readState(repo: string, query: RepositoryQuery, signal: AbortSignal) {
    // Compared by identity afterwards: any save meanwhile means the page changed something.
    const savedBefore = repoManager.get(repo);
    const data = await refreshRead(() => runQuery(repo, query, signal));
    if (
      data.kind === "state" &&
      !signal.aborted &&
      !isHeld(repo) &&
      repoManager.get(repo) === savedBefore
    ) {
      reconcileHiddenRemotes(repo, data.state);
    }
    return data;
  }

  /* Actions */

  /**
   * Hold the repository as `action` needs, run it inside the Safety Net, show what it produced and
   * give the repository back. Rejects with the reason when it is refused, fails or is stopped.
   */
  async function perform(
    repo: string,
    action: RepositoryAction,
    signal?: AbortSignal
  ): Promise<ActionOutcome> {
    const looks = onlyLooks(action);
    if (!looks && host.readOnly) {
      throw new Error(
        l10n.t("This window only shows the repository. Change it in your editor or a terminal.")
      );
    }
    // Opening an editor neither waits for other actions nor blocks them.
    const hold = looks ? undefined : take(repo, WHOLE_TREE.has(action.kind));
    if (hold !== undefined) {
      host.onHold?.(repo);
    }
    try {
      host.beforeAction?.(repo, action);
      // The Safety Net's own client cannot be cancelled, so that an action stopped from the page
      // is still written down as far as it got.
      const { result, record } = await recordedAction(clientFor(repo), action, () =>
        runRepositoryAction(clientFor(repo, signal), action)
      );
      followRemoteChange(repo, action);
      await host.showEffect?.(repo, action, result);
      return { effect: result, record };
    } finally {
      if (hold !== undefined) {
        held.delete(hold);
        host.onRelease?.(repo);
      }
    }
  }

  /** Run an action that the page did not ask for. Rejects with the reason when it fails. */
  async function runAction(repo: string, action: RepositoryAction) {
    host.onDone?.(repo, await perform(repo, action));
  }

  const handlers = {
    "repo.open": ({ repo }) => {
      host.onShow?.(repo);
      return repoManager.get(repo) ?? { columnWidths: null };
    },
    "repo.save": ({ repo, state }) => {
      // Fields the page sends replace the saved ones; the others stay.
      repoManager.setRepoState(repo, { columnWidths: null, ...repoManager.get(repo), ...state });
      return null;
    },
    "git.branches": ({ repo, ...request }, { signal }) => {
      host.onShow?.(repo);
      return refreshRead(async () => loadBranches(clientFor(repo, signal), request));
    },
    "git.commits": ({ repo, ...request }, { signal }) => {
      host.onShow?.(repo);
      return refreshRead(async () =>
        loadCommits(clientFor(repo, signal), {
          ...request,
          dateType: config.dateType(),
          showSignatures: config.showSignatures(),
          showUncommittedChanges: config.showUncommittedChanges()
        })
      );
    },
    "git.commitDetails": ({ repo, commitHash }, { signal }) => {
      host.onShow?.(repo);
      return commitDetails(clientFor(repo, signal), { commitHash, dateType: config.dateType() });
    },
    "git.remotes": ({ repo, branchName }, { signal }) =>
      loadRemotes(clientFor(repo, signal), branchName),
    "git.query": ({ repo, query }, { signal }) =>
      query.kind === "state" ? readState(repo, query, signal) : runQuery(repo, query, signal),
    "git.action": async ({ repo, action }, { signal, afterAnswer }) => {
      const outcome = await perform(repo, action, signal);
      // The page hears of it before anyone is asked about it.
      afterAnswer(() => host.onDone?.(repo, outcome));
      return null;
    }
  } satisfies Partial<RpcHandlers>;

  return { handlers, runAction };
}

export type GitService = ReturnType<typeof createGitService>;
