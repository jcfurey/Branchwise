import { computed } from "@preact/signals";
import { useEffect, useState } from "preact/hooks";

import type { RepositoryQuery, RepositoryQueryData } from "@/backend/types";
import { requestPanelQuery } from "@/webview/lib/queries";
import {
  readFailedSinceRefresh,
  repositoryRevision,
  workspaceRevision,
  workTreeRevision
} from "@/webview/lib/repository-state";
import { selectedRepo } from "@/webview/lib/stores";
import { sameData } from "@/webview/utils/sameData";

type Kind = RepositoryQuery["kind"];

/**
 * The queries that refs, configuration and Git's own files decide, so that a change to nothing
 * but files in the work tree leaves their answers as they are. Only what is named here is left
 * alone then: a query missing from the list is read once too often, and never shown out of date.
 * The forecast and the applied commits also follow `.gitattributes`, which the extension reports
 * as a change of everything.
 */
const DECIDED_BY_REFS: ReadonlySet<Kind> = new Set([
  "appliedCommits",
  "bisect",
  "branchFocus",
  "conflictForecast",
  "pushStatus",
  "stashes"
]);

/**
 * A number that grows with every change after which a query of `kind` has to be read again. Work
 * done in other repositories counts for the workspace listing, and for a query about a repository
 * `elsewhere`, that is, one other than the one shown.
 */
function revisionOf(kind: Kind | undefined, elsewhere = false): number {
  const files = kind !== undefined && DECIDED_BY_REFS.has(kind) ? 0 : workTreeRevision.value;
  const others = elsewhere || kind === "workspace" ? workspaceRevision.value : 0;
  return repositoryRevision.value + files + others;
}

type Answer = { data: RepositoryQueryData | null; error: string | null };

/** One read, and the components that show its answer or wait for it. */
type SharedRead = {
  kind: Kind;
  receivers: Set<(answer: Answer) => void>;
  answer: Answer | null;
  waiting: boolean;
  /** Stops the read; does nothing once it was answered. */
  cancel: () => void;
};

/**
 * The reads of `useRepositoryQuery`, by the key it makes of repository, query and revision. The
 * graph and the Branches pane both show the conflict forecast, and asking twice at once would have Git try
 * every merge twice.
 */
const sharedReads = new Map<string, SharedRead>();

/**
 * Hand `receive` the answer to the read `key` stands for, until the returned function is called.
 * It joins a read under way. An answer already there is as good as a new one only where a change
 * would have moved the revision, as for what refs decide; otherwise it is read again, for
 * everyone showing it. The read stops once nobody waits for it.
 */
function shareRead(
  key: string,
  query: RepositoryQuery,
  repo: string,
  receive: (answer: Answer) => void
): () => void {
  const read: SharedRead = sharedReads.get(key) ?? {
    kind: query.kind,
    receivers: new Set(),
    answer: null,
    waiting: false,
    cancel: () => {}
  };
  sharedReads.set(key, read);
  read.receivers.add(receive);
  if (read.answer?.error === null && DECIDED_BY_REFS.has(query.kind)) {
    receive(read.answer);
  } else if (!read.waiting) {
    read.waiting = true;
    read.cancel = requestPanelQuery(
      query,
      (data, error) => {
        const answer = { data, error };
        read.waiting = false;
        read.answer = answer;
        read.receivers.forEach((each) => each(answer));
      },
      repo
    );
  }
  return () => {
    read.receivers.delete(receive);
    if (read.receivers.size === 0) {
      sharedReads.delete(key);
      read.cancel();
    }
  };
}

/**
 * Whether something on the page could not be read that a change to files alone would leave as it
 * is. The next refresh should try it again whatever changed.
 */
export function refsReadFailed(): boolean {
  return (
    readFailedSinceRefresh() ||
    [...sharedReads.values()].some(
      ({ kind, answer }) => DECIDED_BY_REFS.has(kind) && answer !== null && answer.error !== null
    )
  );
}

/**
 * The answer to `query` about `repo`, read again after every change that can make it another.
 * The last answer stays while the next is read, and stays the same object when the next one says
 * the same, so that nothing drawn from it is drawn again.
 */
export function useRepositoryQuery<K extends Kind>(
  query: Extract<RepositoryQuery, { kind: K }> | null,
  repo = selectedRepo.value
) {
  type Data = Extract<RepositoryQueryData, { kind: K }>;
  const shownRepo = selectedRepo.value;
  const revision = revisionOf(query?.kind, repo !== shownRepo);
  const baseKey = JSON.stringify([repo, query]);
  // An answer is dropped once another repository is shown than when it was asked for, so the
  // repository shown is part of what a read, and those waiting for it, belong to.
  const key = JSON.stringify([baseKey, shownRepo, revision]);
  const [result, setResult] = useState<{
    key: string;
    baseKey: string;
    data: Data | null;
    error: string | null;
  } | null>(null);
  useEffect(() => {
    if (query === null || repo === undefined) {
      return;
    }
    return shareRead(key, query, repo, (answer) =>
      setResult((last) => {
        const data = answer.data?.kind === query.kind ? (answer.data as Data) : null;
        const same = last?.baseKey === baseKey && sameData(last.data, data);
        return { key, baseKey, data: same ? last.data : data, error: answer.error };
      })
    );
  }, [key]);
  return {
    data: result?.baseKey === baseKey ? result.data : null,
    error: result?.key === key ? result.error : null,
    loading: query !== null && result?.key !== key
  };
}

/**
 * An answer to a settled read, the revision the read started at, and when the answer came, as a
 * count of the answers to every settled read so far.
 */
type Settled = {
  revision: number;
  data: RepositoryQueryData | null;
  error: string | null;
  answered: number;
};

/** How many answers settled reads have had, which orders them. */
let answers = 0;

/** One shared read, and the components showing it. */
type SettledRead = {
  listeners: Set<(answer: Settled) => void>;
  latest: Settled | null;
  /** Stops the read under way; null while none is. */
  cancel: (() => void) | null;
  read: () => void;
  /** Stops following the revision. */
  unfollow: () => void;
};

/**
 * The reads of `useSettledRepositoryQuery`, one for each repository and query, which every
 * component showing that query shares: the Workspace pane and the workspace sync dialog list the
 * same repositories, and two listings at once would each take twice as long.
 */
const settledReads = new Map<string, SettledRead>();

/**
 * Show the answers to `query` about `repo` to `listener` until the returned function is called.
 * A listener that arrives during a read joins it; otherwise it starts one, and is shown the last
 * answer, if any, meanwhile.
 */
function followSettledRead(
  baseKey: string,
  query: RepositoryQuery,
  repo: string,
  listener: (answer: Settled) => void
): () => void {
  let shared = settledReads.get(baseKey);
  if (shared === undefined) {
    const revision = computed(() => revisionOf(query.kind));
    const entry: SettledRead = {
      listeners: new Set(),
      latest: null,
      cancel: null,
      read: () => {
        const started = revision.peek();
        entry.cancel = requestPanelQuery(
          query,
          (data, error) => {
            entry.cancel = null;
            entry.latest = { revision: started, data, error, answered: ++answers };
            for (const each of entry.listeners) {
              each(entry.latest);
            }
            if (revision.peek() !== started) {
              entry.read();
            }
          },
          repo
        );
      },
      unfollow: () => {}
    };
    // `subscribe` calls back at once too; the first read is the listener's, below.
    let first = true;
    entry.unfollow = revision.subscribe(() => {
      if (first) {
        first = false;
      } else if (entry.cancel === null) {
        entry.read();
      }
    });
    settledReads.set(baseKey, entry);
    shared = entry;
  }
  const read = shared;
  read.listeners.add(listener);
  if (read.latest !== null) {
    listener(read.latest);
  }
  if (read.cancel === null) {
    read.read();
  }
  return () => {
    read.listeners.delete(listener);
    if (read.listeners.size === 0) {
      read.unfollow();
      read.cancel?.();
      settledReads.delete(baseKey);
    }
  };
}

/**
 * `useRepositoryQuery` about the repository shown, for a read that takes long, such as the status
 * of every repository in the workspace. A new revision does not stop the read under way: stopping
 * it would start the read over on every change, and while the repository keeps changing none would
 * ever finish. The read finishes and shows, and one more then starts if the revision moved on
 * meanwhile, however often it did. Components showing the same query share one read. Another
 * repository or query still stops the read under way once nothing shows it. `answered` tells which
 * of two reads answered last, and is 0 before the first answer.
 */
export function useSettledRepositoryQuery<K extends Kind>(
  query: Extract<RepositoryQuery, { kind: K }> | null
) {
  type Data = Extract<RepositoryQueryData, { kind: K }>;
  const repo = selectedRepo.value;
  const revision = revisionOf(query?.kind);
  const baseKey = JSON.stringify([repo, query]);
  const [result, setResult] = useState<(Settled & { baseKey: string }) | null>(null);
  useEffect(() => {
    if (query === null || repo === undefined) {
      return;
    }
    return followSettledRead(baseKey, query, repo, (answer) => setResult({ ...answer, baseKey }));
  }, [baseKey]);
  const shown = result?.baseKey === baseKey ? result : null;
  return {
    data: shown?.data?.kind === query?.kind ? (shown?.data as Data | null) : null,
    error: shown?.error ?? null,
    loading: query !== null && (shown === null || shown.revision !== revision),
    answered: shown?.answered ?? 0
  };
}
