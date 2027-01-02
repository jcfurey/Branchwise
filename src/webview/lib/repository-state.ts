import { signal } from "@preact/signals";

import type { RepositoryState } from "@/backend/types";
import { headBranch } from "@/webview/lib/stores";

/** The selected repository's refs, remotes and operation, or `null` while none is loaded. */
export const repositoryState = signal<RepositoryState | null>(null);

/** Why the last load of `repositoryState` failed, or `null`. */
export const repositoryStateError = signal<string | null>(null);

/** Bumped by whoever changed the repository, so panels read their data again. */
export const repositoryRevision = signal(0);

/**
 * Bumped instead when only files in the work tree changed: panels showing what files decide read
 * again, and those showing what refs and history decide stay as they are.
 */
export const workTreeRevision = signal(0);

/**
 * Bumped instead after work in a repository that the graph shown cannot hold: what lists or shows
 * other repositories reads again, and nothing about the one shown does.
 */
export const workspaceRevision = signal(0);

/** The `repositoryRevision` at which a read that follows no other last failed. */
let failedAt: number | undefined;

/**
 * Note that a read made at `revision` failed, for a read that is made again only once
 * `repositoryRevision` has moved on. A change to files alone does not move it, so the next
 * refresh has to read everything.
 */
export function noteFailedRead(revision: number): void {
  failedAt = revision;
}

/** Whether a read noted by `noteFailedRead` has failed since the last refresh of everything. */
export function readFailedSinceRefresh(): boolean {
  return failedAt === repositoryRevision.peek();
}

/**
 * The checked-out branch's name for a sentence, or `HEAD` while it is detached. The repository
 * state names it, but that is read apart from the graph and can arrive after the graph is
 * drawn. Until it does, the branch list the graph was drawn from names the branch, so nothing
 * in the graph says `HEAD` for a moment first.
 */
export function checkedOutName(): string {
  return repositoryState.value?.head || headBranch.value || "HEAD";
}
