import { signal } from "@preact/signals";

import type { RepositoryAction } from "@/backend/types";
import type { LocalizedStrings } from "@/strings/webview";
import { revealFolderTitle } from "@/webview/lib/platform";

export type ActivityEntry = {
  id: number;
  repo: string;
  title: string;
  detail: string;
  started: number;
  finished: number | null;
  error: string | null;
  /** Failed while its dialog was hidden or replaced, so the user has not seen the error. */
  unseen?: boolean;
  /** Has Git stop, for an operation that talks to a server, which may never answer. */
  onCancel?: () => void;
};
export const activity = signal<ActivityEntry[]>([]);
/** How many actions this page has started, which numbers them. */
let started = 0;

const titles: Partial<Record<RepositoryAction["kind"], keyof LocalizedStrings>> = {
  addTag: "addTag",
  deleteTag: "deleteTag",
  pushTag: "pushTag",
  createBranch: "createBranch",
  deleteBranch: "deleteBranch",
  renameBranch: "renameBranch",
  checkoutBranch: "checkoutBranch",
  checkoutCommit: "checkout",
  cherrypickCommit: "cherryPick",
  revertCommit: "revert",
  resetToCommit: "reset",
  mergeBranch: "merge",
  mergeCommit: "merge",
  fetchRemote: "fetch",
  addRemote: "addRemote",
  editRemote: "editRemote",
  renameRemote: "renameRemote",
  removeRemote: "removeRemote",
  pushDefault: "defaultPushRemote",
  setTracking: "configureUpstream",
  deleteRemoteRef: "deleteRemoteBranch",
  saveStash: "saveStash",
  stash: "stashes",
  rebase: "startRebase",
  interactiveRebase: "startRebase",
  reword: "editMessage",
  amendCommit: "addStagedToCommit",
  splitCommit: "splitCommit",
  absorb: "absorbStaged",
  recover: "continueOperation",
  conflict: "stageResolution",
  addWorktree: "addWorktree",
  removeWorktree: "removeWorktree",
  openWorktree: "openWorktree",
  submodule: "updateSubmodule",
  restoreFile: "restoreHistoricalFile",
  fixup: "createFixup",
  batch: "batchCherryPick",
  recoverBranch: "recoverBranch",
  viewWorkingTreeFile: "openFileChanges",
  viewRangeFile: "compareRevisions",
  viewHistoricalFile: "openHistoricalFile",
  viewCurrentFile: "openCurrentFile",
  viewCommitChanges: "openAllChanges",
  viewLineChanges: "lineChanges",
  viewRangeChanges: "openAllChanges",
  previewFileRestore: "restorePreview",
  submodulePointer: "stagePointer",
  fetch: "fetch",
  sync: "syncPreview",
  cleanup: "cleanupBranches",
  fastForward: "fastForwardTitle",
  bisectStart: "bisectStart",
  bisectMark: "bisectTitle"
};

export function beginActivity(
  action: RepositoryAction,
  repo: string,
  stop: Pick<ActivityEntry, "onCancel"> = {}
) {
  const details = ["branchName", "remote", "remoteBranch", "commitHash", "path", "name", "tagName"]
    .flatMap((key) =>
      key in action ? [String((action as unknown as Record<string, unknown>)[key] ?? "")] : []
    )
    .filter(Boolean)
    .join(" · ");
  let title = window.l10n[titles[action.kind] ?? "runningGitAction"];
  if (action.kind === "revealWorktree") {
    title = revealFolderTitle();
  }
  if (action.kind === "batch") {
    title = action.operation === "revert" ? window.l10n.batchRevert : window.l10n.batchCherryPick;
  }
  if (action.kind === "submodule") {
    title =
      window.l10n[
        action.operation === "sync"
          ? "syncSubmodule"
          : action.operation === "initialize"
            ? "initializeSubmodule"
            : "updateSubmodule"
      ];
  }
  if (action.kind === "recover") {
    title =
      window.l10n[
        action.resolution === "abort"
          ? "abortOperation"
          : action.resolution === "skip"
            ? "skipOperation"
            : "continueOperation"
      ];
  }
  const entry: ActivityEntry = {
    id: ++started,
    repo,
    title,
    detail: details,
    started: Date.now(),
    finished: null,
    error: null,
    ...stop
  };
  activity.value = [entry, ...activity.value].slice(0, 100);
  return entry;
}

function change(entry: ActivityEntry, fields: Partial<ActivityEntry>) {
  activity.value = activity.value.map((other) =>
    other.id === entry.id ? Object.assign({}, other, fields) : other
  );
}

/** Keep a failure that no dialog showed visible until the user opens Git Activity. */
export function reportUnseenFailure(entry: ActivityEntry) {
  change(entry, { unseen: true });
}

export function markFailuresSeen() {
  if (activity.value.some((entry) => entry.unseen)) {
    activity.value = activity.value.map((entry) =>
      entry.unseen ? Object.assign({}, entry, { unseen: false }) : entry
    );
  }
}

export function finishActivity(entry: ActivityEntry, error: string | null) {
  change(entry, { finished: Date.now(), error });
}
