import { stat } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";

import { absorbStaged } from "@/backend/actions/absorb";
import { checkoutBranch, createBranch, deleteBranch, renameBranch } from "@/backend/actions/branch";
import {
  checkoutCommit,
  cherrypickCommit,
  resetToCommit,
  revertCommit
} from "@/backend/actions/commit";
import { amendCommit, rewordCommit } from "@/backend/actions/editCommit";
import { runHistoryAction } from "@/backend/actions/history";
import { mergeBranch, mergeCommit } from "@/backend/actions/merge";
import {
  interactiveRebase,
  rebaseBranch,
  recoverOperation,
  requireIdle
} from "@/backend/actions/rebase";
import { fetchRemote } from "@/backend/actions/remote";
import { manageRemote } from "@/backend/actions/remotes";
import { undoSafetyRecord } from "@/backend/actions/safetyNet";
import { splitCommit } from "@/backend/actions/splitCommit";
import { addTag, deleteTag, pushTag } from "@/backend/actions/tag";
import { runWorkflowAction } from "@/backend/actions/workflows";
import { viewCurrentFile, viewWorkingTreeFile } from "@/backend/actions/workingTree";
import type { GitClient } from "@/backend/gitClient";
import { loadOperation } from "@/backend/queries/operation";
import { loadStashes } from "@/backend/queries/repository";
import { loadWorkingTree } from "@/backend/queries/workingTree";
import { loadWorktrees } from "@/backend/queries/worktrees";
import type { RepositoryAction, RestoreBackup, StashDetails } from "@/backend/types";
import { literalPath } from "@/backend/utils/history";
import { keptOnlyByHead } from "@/backend/utils/keptCommits";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { runGit } from "@/backend/utils/runGit";
import { readStatus } from "@/backend/utils/status";
import { protectFromChanges } from "@/backend/utils/untracked";
import { requireBranchName, resolveCommit } from "@/backend/utils/validation";
import { abbrevCommit } from "@/shared/string";

export type RepositoryEffect =
  | { kind: "worktree"; path: string }
  /** A folder to show in the system's file manager. */
  | { kind: "reveal"; path: string }
  /** `status` is the conflict's two-letter code from `git status`, such as `UU` or `DD`. */
  | { kind: "conflict"; path: string; status: string }
  | { kind: "document"; text: string }
  | { kind: "diff"; left: string | null; right: string | null; before: string; after: string }
  /**
   * Several diffs in one editor titled `title`, each as `diff` describes one, except that a side
   * may also name a commit's first parent as `<commit>^`.
   */
  | {
      kind: "changes";
      title: string;
      files: Array<{ left: string | null; right: string | null; before: string; after: string }>;
    }
  | { kind: "historicalFile"; hash: string; path: string }
  /** A file of the work tree, by its absolute path. */
  | { kind: "workingFile"; path: string }
  | {
      kind: "workingTreeDiff";
      before: string;
      after: string;
      left: string | null;
      right: string | null;
      workingPath: string | null;
      staged: boolean;
    }
  | { kind: "restoreDiff"; hash: string; sourcePath: string; destination: string; exists: boolean }
  | { kind: "restored"; backup: RestoreBackup | null }
  | { kind: "nestedRepository"; path: string }
  | void;

async function findStash(git: GitClient, stash: StashDetails) {
  const stashes = await loadStashes(git);
  const exact = stashes.find((item) => item.ref === stash.ref && item.hash === stash.hash);
  if (exact !== undefined) {
    return exact;
  }
  const matches = stashes.filter((item) => item.hash === stash.hash);
  if (matches.length !== 1) {
    throw new Error(l10n.t("The stash list changed. Reload it before continuing."));
  }
  return matches[0]!;
}

async function isFolder(folder: string) {
  return stat(folder).then(
    (entry) => entry.isDirectory(),
    () => false
  );
}

export async function runRepositoryAction(
  git: GitClient,
  action: RepositoryAction
): Promise<RepositoryEffect> {
  switch (action.kind) {
    case "addTag":
      return addTag(git, action);
    case "deleteTag":
      return deleteTag(git, action);
    case "pushTag":
      return pushTag(git, action);
    case "createBranch":
      return createBranch(git, action);
    case "deleteBranch":
      return deleteBranch(git, action);
    case "renameBranch":
      return renameBranch(git, action);
    case "checkoutBranch":
      return checkoutBranch(git, action);
    case "checkoutCommit":
      return checkoutCommit(git, action);
    case "cherrypickCommit":
      return cherrypickCommit(git, action);
    case "revertCommit":
      return revertCommit(git, action);
    case "resetToCommit":
      return resetToCommit(git, action);
    case "mergeBranch":
      return mergeBranch(git, action);
    case "mergeCommit":
      return mergeCommit(git, action);
    case "fetchRemote":
      return fetchRemote(git, action);
    case "viewWorkingTreeFile":
      return viewWorkingTreeFile(git, action.path, action.group);
    case "viewCurrentFile":
      return viewCurrentFile(git, action.path);
    case "submodulePointer":
    case "fetch":
    case "sync":
    case "cleanup":
    case "fastForward":
    case "bisectStart":
    case "bisectMark":
      return runWorkflowAction(git, action);
    case "submodule":
    case "restoreFile":
    case "undoRestore":
    case "previewFileRestore":
    case "fixup":
    case "batch":
    case "recoverBranch":
    case "viewRangeFile":
    case "viewHistoricalFile":
    case "viewCommitChanges":
    case "viewLineChanges":
    case "viewRangeChanges":
      return runHistoryAction(git, action);
    case "addRemote":
    case "editRemote":
    case "renameRemote":
    case "removeRemote":
    case "pushDefault":
    case "setTracking":
    case "deleteRemoteRef":
      return manageRemote(git, action);
    case "saveStash": {
      await requireIdle(git);
      const newest = () => resolveCommit(git, "refs/stash").catch(() => "");
      const before = await newest();
      await git.raw([
        "stash",
        "push",
        ...(action.includeUntracked ? ["--include-untracked"] : []),
        "--message",
        action.message || "Branchwise stash"
      ]);
      // With nothing to stash, Git only prints that and succeeds.
      if ((await newest()) === before) {
        throw new Error(
          action.includeUntracked
            ? l10n.t("There are no changes to stash.")
            : l10n.t(
                "There are no changes to stash. Choose “Include untracked files” to stash untracked files as well."
              )
        );
      }
      return;
    }
    case "stash": {
      const stash = await findStash(git, action.stash);
      if (action.operation === "inspect") {
        return {
          kind: "document",
          text: await git.raw([
            "stash",
            "show",
            "--patch",
            "--include-untracked",
            "--no-ext-diff",
            "--no-textconv",
            stash.hash
          ])
        };
      }
      if (action.operation !== "drop") {
        await requireIdle(git);
        // Git itself refuses over the untracked files a stash holds, but not over its tracked ones.
        await protectFromChanges(git, [[stash.hash, await resolveCommit(git, `${stash.hash}^1`)]]);
        await runGit(git, [
          "stash",
          "apply",
          ...(action.reinstateIndex ? ["--index"] : []),
          stash.hash
        ]);
      }
      // A conflicting pop leaves the stash intact. Resolve its selector again
      // after apply, since another Git client may have pushed a newer stash.
      if (action.operation === "drop" || action.operation === "pop") {
        await git.raw(["stash", "drop", (await findStash(git, stash)).ref]);
      }
      return;
    }
    case "rebase":
      return rebaseBranch(git, action.branch, action.onto, action.expectedHead);
    case "interactiveRebase":
      return interactiveRebase(git, action.plan);
    case "reword":
      return rewordCommit(git, action.plan, action.message);
    case "amendCommit":
      return amendCommit(git, action.plan);
    case "splitCommit":
      return splitCommit(git, action.plan, action.messages, action.assignment);
    case "absorb":
      return absorbStaged(git, action.plan);
    case "recover": {
      const current = await loadOperation(git);
      if (
        current === null ||
        current.id !== action.operation.id ||
        current.kind !== action.operation.kind
      ) {
        throw new Error(l10n.t("The operation changed. Refresh its status before continuing."));
      }
      if (action.resolution === "skip" && current.kind === "merge") {
        throw new Error(l10n.t("A merge cannot be skipped. Continue or abort it."));
      }
      if (
        action.resolution === "continue" &&
        (await readStatus(git)).files.some((file) => file.conflicted)
      ) {
        throw new Error(l10n.t("Resolve and stage the conflicted files before continuing."));
      }
      return recoverOperation(git, current.kind, action.resolution);
    }
    case "conflict": {
      const conflict = (await loadWorkingTree(git)).find(
        (file) => file.group === "conflicts" && file.path === action.path
      );
      if (conflict === undefined) {
        throw new Error(l10n.t("This file is no longer conflicted. Refresh the graph."));
      }
      if (action.operation === "stage") {
        await git.raw(["add", "--", literalPath(action.path)]);
        return;
      }
      const root = (await git.raw(["rev-parse", "--show-toplevel"])).trim();
      return { kind: "conflict", path: path.join(root, action.path), status: conflict.status };
    }
    case "addWorktree": {
      if (!path.isAbsolute(action.path)) {
        throw new Error(l10n.t("Enter an absolute folder path for the worktree."));
      }
      await requireBranchName(git, action.branch);
      const start = action.newBranch ? await resolveCommit(git, action.startPoint) : action.branch;
      await git.raw([
        "worktree",
        "add",
        ...(action.newBranch ? ["--no-track", "-b", action.branch] : []),
        "--",
        action.path,
        start
      ]);
      return;
    }
    case "undoSafetyNet":
      return undoSafetyRecord(git, action.id);
    case "openWorktree":
    case "revealWorktree":
    case "removeWorktree": {
      const worktrees = await loadWorktrees(git);
      const worktree = worktrees.find((entry) => entry.path === normalizeRepoPath(action.path));
      if (worktree === undefined || worktree.bare || worktree.prunable) {
        throw new Error(l10n.t("This worktree is no longer available. Refresh the worktree list."));
      }
      if (action.kind !== "removeWorktree") {
        // Git counts a folder as missing only once it looks; it may have gone since.
        if (!(await isFolder(worktree.path))) {
          throw new Error(
            l10n.t("This worktree is no longer available. Refresh the worktree list.")
          );
        }
        return {
          kind: action.kind === "openWorktree" ? "worktree" : "reveal",
          path: worktree.path
        };
      }
      const current = normalizeRepoPath((await git.raw(["rev-parse", "--show-toplevel"])).trim());
      if (worktree.path === current || worktrees[0]?.path === worktree.path) {
        throw new Error(l10n.t("The current or main worktree cannot be removed here."));
      }
      if (worktree.head !== action.expectedHead) {
        throw new Error(l10n.t("The worktree changed. Inspect it before removing it."));
      }
      // A detached HEAD and its reflog go with the worktree, and with them the only record of
      // where its commits were.
      if (worktree.branch === "" && (await keptOnlyByHead(git, worktree.head))) {
        throw new Error(
          l10n.t(
            "This worktree is at commit {0}, which no branch or tag keeps. Removing the worktree would leave its commits out of reach. Create a branch at that commit first.",
            abbrevCommit(worktree.head)
          )
        );
      }
      await git.raw(["worktree", "remove", "--", worktree.path]);
      return;
    }
  }
}
