import * as l10n from "@vscode/l10n";

export function getWorkflowLocalizedStrings() {
  return {
    submoduleChanges: l10n.t("Compare Submodule Revisions"),
    stagePointer: l10n.t("Stage Submodule Pointer"),
    unstagePointer: l10n.t("Unstage Submodule Pointer"),
    pointerHint: l10n.t(
      "Only this parent gitlink is staged or unstaged. Child files and .gitmodules keep their current staging."
    ),
    childCheckout: l10n.t("Child checkout"),
    parentCommitLabel: l10n.t("Parent commit"),
    parentIndexLabel: l10n.t("Parent index"),
    parentCheckout: l10n.t("Open Parent Graph"),
    childGraph: l10n.t("Open Child Graph"),
    stagedPointer: l10n.t("Compare staged pointer"),
    newPointer: l10n.t("This is a newly added submodule pointer."),
    removedCommits: l10n.t("Removed Commits"),
    addedCommits: l10n.t("Added Commits"),
    syncPreview: l10n.t("Review Synchronization"),
    previewPush: l10n.t("Preview Push"),
    previewPull: l10n.t("Fetch & Preview Pull"),
    fetchPreview: l10n.t("Fetch & Refresh Preview"),
    fetchedTipHint: l10n.t(
      "Remote commits reflect the last fetch. Refresh the preview to check for newer commits."
    ),
    incomingCommits: l10n.t("Incoming Commits"),
    outgoingCommits: l10n.t("Outgoing Commits"),
    showBranchHistory: l10n.t("Show Branch History in Graph"),
    noRemoteBranch: l10n.t("No fetched remote branch. A push creates it if it does not exist."),
    cannotFastForward: l10n.t(
      "A fast-forward update is unavailable. Inspect the incoming and outgoing commits."
    ),
    fastForward: l10n.t("Apply Reviewed Fast-forward"),
    workspaceSync: l10n.t("Workspace Fetch & Update"),
    fetchSelected: l10n.t("Fetch Selected Repositories"),
    fetchAllRepos: l10n.t("Fetch All Repositories"),
    selectAllRepos: l10n.t("Select all available repositories"),
    workspaceSyncHint: l10n.t(
      "Fetch runs independently for each selected repository. Review its upstream commits before updating its current branch."
    ),
    queued: l10n.t("Queued"),
    bulkFetch: l10n.t("Fetch All"),
    bulkPull: l10n.t("Pull All"),
    bulkPush: l10n.t("Push All"),
    bulkActions: l10n.t("Actions on the listed repositories"),
    bulkFetchHint: l10n.t(
      "Fetches every remote of each listed repository. No branch, work tree or index changes."
    ),
    bulkPullHint: l10n.t(
      "Fast-forwards the checked-out branch of each listed repository to its fetched upstream. Anything that cannot simply move forward is skipped; nothing is merged or forced."
    ),
    bulkPushHint: l10n.t(
      "Pushes each branch that is ahead of its upstream branch. Branches without an upstream, or with commits to pull first, are skipped; nothing is forced."
    ),
    bulkFetchStep: l10n.t("Fetch every remote"),
    bulkPushStep: l10n.t("{0} → {1}, {2} commits"),
    bulkPushStepOne: l10n.t("{0} → {1}, 1 commit"),
    bulkSkipBranch: l10n.t("Skip {0}: {1}"),
    bulkSkipRepository: l10n.t("Skip: {0}"),
    bulkSkipOperation: l10n.t("an operation is in progress"),
    bulkSkipUncommitted: l10n.t("uncommitted changes"),
    bulkSkipDetached: l10n.t("HEAD is detached"),
    bulkSkipNoUpstream: l10n.t("no upstream branch"),
    bulkSkipUpstreamGone: l10n.t("its upstream branch was deleted"),
    bulkSkipDiverged: l10n.t("it has commits of its own and commits to pull"),
    bulkSkipSharedUpstream: l10n.t("its upstream is a shared branch with another name"),
    bulkSkipUpToDate: l10n.t("already up to date"),
    bulkSkipNothingToPush: l10n.t("nothing to push"),
    bulkSkipUninitialized: l10n.t("not initialized"),
    bulkSkipNoRemote: l10n.t("no remote"),
    bulkSkipUnreadable: l10n.t("it could not be read"),
    bulkNothingToDo: l10n.t("Nothing to do in the listed repositories."),
    bulkRunFetch: l10n.t("Fetch {0} Repositories"),
    bulkRunFetchOne: l10n.t("Fetch 1 Repository"),
    bulkRunPush: l10n.t("Push {0} Branches"),
    bulkRunPushOne: l10n.t("Push 1 Branch"),
    bulkSkipped: l10n.t("Skipped"),
    bulkSummary: l10n.t("{0} completed · {1} skipped · {2} failed"),
    reviewUpdate: l10n.t("Review Update"),
    cleanupBranches: l10n.t("Clean Up Merged Branches"),
    cleanupHint: l10n.t(
      "Select local branches fully merged into this HEAD. Current worktree branches, main, master, and remote default branches are protected."
    ),
    deleteSelectedBranches: l10n.t("Delete Selected Branches"),
    noMergedBranches: l10n.t("No removable merged branches."),
    fastForwardTitle: l10n.t("Fast-forward Branches"),
    fastForwardHint: l10n.t(
      "Move local branches up to their upstream when they have no commits of their own. Nothing is checked out, and the checked-out branch moves only when it has no uncommitted changes."
    ),
    fetchAllAndRefresh: l10n.t("Fetch All & Refresh"),
    noFastForwards: l10n.t(
      "No branch can move: each one with an upstream is up to date or has commits of its own."
    ),
    fastForwardBehind: l10n.t("{0} → {1}, {2} new commits"),
    fastForwardBehindOne: l10n.t("{0} → {1}, 1 new commit"),
    fastForwardSkipped: l10n.t("Not moved"),
    fastForwardDiverged: l10n.t("{0} has commits of its own; pull or rebase it instead"),
    fastForwardWorktree: l10n.t("{0} is checked out in another worktree"),
    fastForwardUncommitted: l10n.t("{0} is checked out here with uncommitted changes"),
    fastForwardRun: l10n.t("Fast-forward {0} Branches"),
    fastForwardRunOne: l10n.t("Fast-forward 1 Branch"),
    fastForwardDone: l10n.t("Fast-forwarded {0} branches."),
    fastForwardDoneOne: l10n.t("Fast-forwarded 1 branch."),
    bisectTitle: l10n.t("Find a Regression (Bisect)"),
    bisectHint: l10n.t(
      "Choose a known good and known bad commit. Git checks out candidates; test each one, then mark it good, bad, or untestable. Reset returns to your original checkout."
    ),
    bisectGood: l10n.t("Known good commit"),
    bisectBad: l10n.t("Known bad commit"),
    bisectChooseGood: l10n.t("Use as Good Bisect Commit"),
    bisectChooseBad: l10n.t("Use as Bad Bisect Commit"),
    bisectStart: l10n.t("Start Bisect"),
    bisectMarkGood: l10n.t("Mark Good"),
    bisectMarkBad: l10n.t("Mark Bad"),
    bisectSkip: l10n.t("Skip Untestable Commit"),
    bisectReset: l10n.t("Reset Bisect"),
    bisectActive: l10n.t("Bisect in progress"),
    bisectRemaining: l10n.t("{0} candidate commits remain"),
    bisectRemainingOne: l10n.t("1 candidate commit remains"),
    bisectFound: l10n.t("First bad commit"),
    bisectAmbiguous: l10n.t(
      "Skipped commits prevent identifying a single first bad commit. Reset and repeat with those commits testable."
    ),
    bisectOriginal: l10n.t("Original checkout"),
    bisectResetConfirm: l10n.t("End this bisect and return to {0}?")
  };
}
