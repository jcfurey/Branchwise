import type * as vscode from "vscode";

import { normalizeRepoPath } from "@/backend/utils/repoPath";

export function getSourceControlRepo(sourceControl?: Pick<vscode.SourceControl, "rootUri">) {
  const repoPath = sourceControl?.rootUri?.fsPath;
  return typeof repoPath === "string" && repoPath.length > 0
    ? normalizeRepoPath(repoPath)
    : undefined;
}

/** Keep the latest Source Control click until the page is ready to select its repository. */
export function createRepoSelection(send: (repo: string) => void) {
  let ready = false;
  let pendingRepo: string | undefined;

  function flush() {
    if (ready && pendingRepo !== undefined) {
      const repo = pendingRepo;
      pendingRepo = undefined;
      send(repo);
    }
  }

  return {
    select(repo: string) {
      pendingRepo = normalizeRepoPath(repo);
      flush();
    },
    /** The page listens from now on. */
    markReady() {
      ready = true;
      flush();
    }
  };
}
