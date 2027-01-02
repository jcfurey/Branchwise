import * as l10n from "@vscode/l10n";

export function getRepositoryLocalizedStrings() {
  return {
    manageRemotes: l10n.t("Remotes"),
    addRemote: l10n.t("Add Remote"),
    editRemote: l10n.t("Edit URLs"),
    renameRemote: l10n.t("Rename Remote"),
    removeRemote: l10n.t("Remove Remote"),
    fetchUrls: l10n.t("Fetch URLs (one per line)"),
    pushUrls: l10n.t("Push URLs (blank uses fetch URLs)"),
    remotePushUrls: l10n.t("Push URLs"),
    defaultPushRemote: l10n.t("Default Push Remote"),
    defaultSetting: l10n.t("Use Git default"),
    none: l10n.t("None"),
    save: l10n.t("Save"),
    remoteName: l10n.t("Remote name"),
    remoteUrl: l10n.t("URL"),
    fetchAfterAdding: l10n.t("Fetch after adding"),
    removeRemoteConfirm: l10n.t(
      "Remove remote {0} and its remote-tracking references? The remote server and local branches will remain."
    ),
    deleteRemoteBranch: l10n.t("Delete Remote Branch"),
    deleteRemoteTag: l10n.t("Delete Remote Tag"),
    deleteRemoteRefConfirm: l10n.t(
      "Delete {0} from remote {1}? This changes the remote repository for everyone using it."
    ),
    configureUpstream: l10n.t("Configure Upstream"),
    upstreamBranch: l10n.t("Upstream Branch"),
    trackingStatus: l10n.t("{0}: {1} ahead, {2} behind"),
    upstreamGone: l10n.t("Upstream no longer exists"),
    noUpstream: l10n.t("No upstream configured"),
    worktreeAt: l10n.t("Checked out at {0}"),
    forceWithLease: l10n.t("Force with lease (replace rewritten history)"),
    forcePushConfirm: l10n.t(
      "Replace the history of {0} on {1}? The push will succeed only if the remote still points to the last fetched commit {2}."
    ),
    fetchBeforeCheckout: l10n.t("Fetch the latest remote revision before checkout"),
    loadingRepository: l10n.t("Loading repository details"),
    runningGitAction: l10n.t("Running Git operation"),
    unableToRunGitAction: l10n.t("Unable to complete Git operation"),
    unableToLoadRepository: l10n.t("Unable to load repository details"),
    stashes: l10n.t("Stashes"),
    saveStash: l10n.t("Save Stash"),
    includeUntracked: l10n.t("Include untracked files"),
    inspectStash: l10n.t("Inspect Stash"),
    applyStash: l10n.t("Apply Stash"),
    popStash: l10n.t("Pop Stash"),
    dropStash: l10n.t("Drop Stash"),
    dropStashConfirm: l10n.t("Permanently drop stash {0}?"),
    reinstateIndex: l10n.t("Restore staged changes as staged"),
    noStashes: l10n.t("No stashes saved."),
    worktrees: l10n.t("Worktrees"),
    addWorktree: l10n.t("Create Worktree"),
    openWorktree: l10n.t("Open in New Window"),
    removeWorktree: l10n.t("Remove Worktree"),
    worktreePath: l10n.t("Absolute Folder Path"),
    newBranch: l10n.t("Create a new branch"),
    startPoint: l10n.t("Start Point (for a new branch)"),
    removeWorktreeConfirm: l10n.t(
      "Remove worktree {0}? Git will refuse if it contains uncommitted or untracked files. Its branch will remain."
    ),
    lockedWorktree: l10n.t("Locked"),
    prunableWorktree: l10n.t("Missing worktree"),
    currentWorktree: l10n.t("Current worktree"),
    detachedHead: l10n.t("Detached HEAD"),
    worktreeLabel: l10n.t("worktree: {0}"),
    worktreeTitle: l10n.t("Worktree: {0}"),
    worktreeDirty: l10n.t("Has uncommitted changes"),
    openWorktreeWindow: l10n.t("Open Worktree in New Window"),
    // Showing a worktree's folder, named as VS Code names it on Windows, macOS and elsewhere.
    revealWorktreeWindows: l10n.t("Reveal in File Explorer"),
    revealWorktreeMac: l10n.t("Reveal in Finder"),
    revealWorktreeOther: l10n.t("Open Containing Folder"),
    rebaseOnto: l10n.t("Move Current Branch onto This (Rebase)"),
    rebaseConfirm: l10n.t(
      "Rebase {0} onto {1}? This rewrites commits on the current branch and preserves merge structure. Commit or stash your changes first."
    ),
    interactiveRebase: l10n.t("Edit Commits After This (Interactive Rebase)"),
    rebasePlanTitle: l10n.t("Interactive Rebase"),
    rebasePlanDescription: l10n.t(
      "Commits run from top to bottom. Squash combines a commit with the previous retained commit. Reword edits its message. Drop removes it from this branch."
    ),
    pickCommit: l10n.t("Pick"),
    rewordCommit: l10n.t("Reword"),
    squashCommit: l10n.t("Squash"),
    dropCommit: l10n.t("Drop"),
    moveEarlier: l10n.t("Move Earlier"),
    moveLater: l10n.t("Move Later"),
    movedEntry: l10n.t("Moved {0} to position {1} of {2}."),
    startRebase: l10n.t("Start Rebase"),
    combinedMessage: l10n.t("Message of the combined commit {0}"),
    combinedMessageHint: l10n.t(
      "Squash keeps these messages in one commit; Fixup messages are left out. Edit the result here."
    ),
    combinedMessageRequired: l10n.t("The combined commit needs a message."),
    editMessage: l10n.t("Edit Message"),
    editMessageIntro: l10n.t("Edit the message of {0}. Its changes stay as they are."),
    commitMessage: l10n.t("Commit message"),
    saveMessage: l10n.t("Save Message"),
    rewritesOneLater: l10n.t("The commit after it is rewritten too and gets a new ID."),
    rewritesLater: l10n.t("The {0} commits after it are rewritten too and get new IDs."),
    alreadyPushed: l10n.t(
      "This commit is already on a remote. Sharing the rewritten history needs a force push, and anyone who fetched it has to rebase their work onto it."
    ),
    addStagedToCommit: l10n.t("Add Staged Changes to This Commit"),
    addStagedConfirm: l10n.t("Add these staged changes to {0}?"),
    addStagedSubmit: l10n.t("Add Staged Changes"),
    explainAddStaged: l10n.t(
      "The changes are committed as a fixup! commit, which an autosquash rebase then folds into this commit. If the rebase stops on a conflict, the status strip offers Continue and Abort, and Abort leaves the changes in the fixup! commit."
    ),
    splitCommit: l10n.t("Split Commit"),
    splitIntro: l10n.t(
      "Split {0} into several commits. Choose the part each file or hunk goes to. The parts are committed in order, each with the original author and date."
    ),
    explainSplit: l10n.t(
      "The parts are built from the commit's parent without touching the working tree or the index, and together they must make exactly the original commit. The commits after it are made again on the last part with the same files, so no rebase runs and uncommitted changes stay as they are."
    ),
    splitPart: l10n.t("Part {0}"),
    splitPartMessage: l10n.t("Message of Part {0}"),
    addSplitPart: l10n.t("+ Part"),
    removeSplitPart: l10n.t("Remove Part {0}"),
    splitFilePart: l10n.t("Part for {0}"),
    splitHunkPart: l10n.t("Part for {0} at {1}"),
    splitHunks: l10n.t("{0} hunks: choose a part for each"),
    splitByHunk: l10n.t("By hunk"),
    splitMoreLines: l10n.t("{0} more lines"),
    splitMoreLine: l10n.t("1 more line"),
    splitPreview: l10n.t("{0} commits: {1}"),
    splitPartFiles: l10n.t("Part {0} ({1} files)"),
    splitPartOneFile: l10n.t("Part {0} (1 file)"),
    splitPartsJoin: l10n.t("{0}, {1}"),
    splitEmptyPart: l10n.t("Choose at least one file or hunk for Part {0}."),
    splitNoMessage: l10n.t("Enter a message for Part {0}."),
    absorbStaged: l10n.t("Absorb Staged Changes"),
    absorbIntro: l10n.t(
      "Each staged hunk becomes part of a fixup! commit for the commit of this branch that last changed its lines. Unstaged and untracked changes stay as they are."
    ),
    absorbLeft: l10n.t("Left staged"),
    absorbNothing: l10n.t("None of the staged changes can be absorbed, so nothing would change."),
    createFixupCommits: l10n.t("Create Fixup Commits"),
    createAndSquash: l10n.t("Create and Squash Now"),
    explainCreateAndSquash: l10n.t(
      "Create and Squash Now then opens the interactive rebase editor with each fixup arranged after its commit. Nothing is rewritten until you start the rebase there."
    ),
    absorbNeedsClean: l10n.t(
      "To squash now, nothing else may be staged, unstaged or untracked, since the rebase needs a clean working tree. The fixup commits can still be created and squashed later."
    ),
    absorbRootTarget: l10n.t(
      "A fixup goes into the first commit of the history, which the rebase editor cannot rewrite, so it cannot be squashed from here."
    ),
    absorbAdded: l10n.t("added file"),
    absorbDeleted: l10n.t("deleted file"),
    absorbRenamed: l10n.t("renamed or copied file"),
    absorbBinary: l10n.t("binary file"),
    absorbSpecial: l10n.t("mode or file type changed"),
    absorbOutside: l10n.t("lines last changed by a commit already pushed or older than the branch"),
    absorbSeveral: l10n.t("lines last changed by more than one commit"),
    absorbNoContext: l10n.t("no surrounding lines to tell which commit it belongs to"),
    operationInProgress: l10n.t("{0} in progress"),
    conflictedFiles: l10n.t("Conflicted Files"),
    continueOperation: l10n.t("Continue"),
    abortOperation: l10n.t("Abort"),
    skipOperation: l10n.t("Skip Commit"),
    recoveryConfirm: l10n.t(
      "{0} the current {1}? Abort restores the pre-operation state; Skip discards the current patch."
    ),
    openConflict: l10n.t("Open Conflict"),
    showMoreRefs: l10n.t("Show {0} more ({1} hidden)"),
    dropdownPage: l10n.t("{0}–{1} of {2}. Type to narrow the list, or use the arrow keys."),
    stageResolution: l10n.t("Stage Resolution"),
    stageResolutionConfirm: l10n.t("Mark {0} as resolved and stage its current contents?"),
    mergeOperation: l10n.t("Merge"),
    rebaseOperation: l10n.t("Rebase"),
    cherryPickOperation: l10n.t("Cherry-pick"),
    revertOperation: l10n.t("Revert"),

    // Branches pane
    branchesPane: l10n.t("Branches"),
    localBranches: l10n.t("Local Branches"),
    tags: l10n.t("Tags"),
    refFilter: l10n.t("Filter branches, tags and stashes…"),
    noMatchingRefs: l10n.t("Nothing matches this filter."),
    noTags: l10n.t("No tags."),
    createBranchHere: l10n.t("New Branch"),
    newBranchFrom: l10n.t("Create a branch at {0}"),
    remoteBranchesShown: l10n.t("Remote branches are shown in the graph. Click to hide them."),
    remoteBranchesHidden: l10n.t("Remote branches are hidden from the graph. Click to show them."),
    hiddenFromGraph: l10n.t("Hidden from the graph. Selecting a remote branch shows them again."),
    refActions: l10n.t("Actions for {0}"),
    pinBranch: l10n.t("Pin {0} to the top"),
    unpinBranch: l10n.t("Unpin {0}"),
    pinnedBranch: l10n.t("Pinned"),
    sortBranchesByRecent: l10n.t("Sort by most recent commit"),
    branchesSortedByRecent: l10n.t("Sorted by most recent commit. Click to sort by name."),
    branchesSortedByName: l10n.t("Sorted by name. Click to sort by most recent commit."),
    branchMerged: l10n.t("merged"),
    branchMergedTitle: l10n.t("Already merged into {0}: deleting it loses no commits"),
    branchGone: l10n.t("gone"),
    branchStale: l10n.t("stale"),
    branchStaleTitle: l10n.t("No commits for {0} days"),
    branchDiverged: l10n.t("Diverged: {0} ahead of and {1} behind its upstream"),
    remoteActions: l10n.t("Actions for remote {0}"),
    showRemoteInGraph: l10n.t("Show remote {0} in the graph"),
    hideRemoteFromGraph: l10n.t("Hide remote {0} from the graph"),
    applyShort: l10n.t("Apply"),
    popShort: l10n.t("Pop"),
    settingsTools: l10n.t("Settings & Tools"),
    openSettings: l10n.t("Open Extension Settings"),
    gettingStarted: l10n.t("Getting Started"),
    learnMore: l10n.t("Learn More"),

    // The legend: each symbol the graph uses, its name, then what it means.
    legend: l10n.t("Legend"),
    // The name of the branch on the legend's sample labels.
    legendSampleBranch: l10n.t("feature"),
    legendCommit: l10n.t("Commit"),
    legendCommitHint: l10n.t("A commit, on the lane of the branch it belongs to."),
    legendHead: l10n.t("Checked-out commit (HEAD)"),
    legendHeadHint: l10n.t(
      "The commit you have checked out, as a ring. Its row's description is bold."
    ),
    legendMerge: l10n.t("Merge commit"),
    legendMergeHint: l10n.t("A commit with two or more parents, as a ring around a dot."),
    legendUncommitted: l10n.t("Uncommitted changes"),
    legendUncommittedHint: l10n.t(
      "Changes in the work tree and the index, in grey above the checked-out commit."
    ),
    legendUnpushed: l10n.t("Unpushed commit"),
    legendUnpulled: l10n.t("Unpulled commit"),
    legendConflict: l10n.t("Conflict forecast"),
    legendConflictHint: l10n.t(
      "Merging this branch into yours would conflict; the number counts the files, which its tooltip names."
    ),
    legendBranch: l10n.t("Branch"),
    legendBranchHint: l10n.t(
      "A local branch. A cloud at its end stands for the remote branch of the same name on the same commit."
    ),
    legendRemote: l10n.t("Remote branch"),
    legendRemoteHint: l10n.t("A remote branch with no local branch of the same name here."),
    legendTag: l10n.t("Tag"),
    legendTagHint: l10n.t("A tag."),
    legendMore: l10n.t("More labels"),
    legendMoreHint: l10n.t("The labels that do not fit on the row, counted. Its menu lists them."),
    legendWorktree: l10n.t("Other worktree"),
    legendWorktreeHint: l10n.t(
      "Another worktree has this branch or commit checked out. A dot means it has uncommitted changes."
    ),
    legendDimmed: l10n.t("Dimmed history"),
    legendDimmedHint: l10n.t("While a branch is focused, commits outside its history turn grey."),
    legendFocus: l10n.t("Branch focus"),
    legendFocusHint: l10n.t(
      "Above the graph while a branch is focused, with ways to pause, dim more or less, or clear the focus."
    ),
    legendHidden: l10n.t("Hidden branches"),
    legendHiddenHint: l10n.t(
      "Above the graph while name patterns hide branches, with ways to show them or edit the patterns."
    ),

    // Hidden branches
    hiddenBranches: l10n.t("Hidden Branches"),
    hideBranchesLikeThis: l10n.t("Hide Branches Like This"),
    hiddenBranchesExplain: l10n.t(
      "Branches whose names match these patterns are left out of the graph and the branch lists. Write one pattern per line: * matches any characters, / included, and ? any one character. Remote branches are matched without their remote's name, so dependabot/* also hides origin/dependabot/npm/foo. The checked-out branch and the selected branch always stay shown."
    ),
    hiddenBranchPatterns: l10n.t("Patterns, one per line"),
    hiddenBranchesPreview: l10n.t("Branches each pattern hides"),
    branchesHiddenByPatterns: l10n.t("Branches hidden by name patterns: {0}"),
    showHiddenBranches: l10n.t("Show all"),
    editHiddenBranches: l10n.t("Edit patterns"),
    selectionMatchesHiddenPattern: l10n.t(
      "This branch matches a hidden-branch pattern. It stays shown while selected."
    ),

    // Guidance
    commitMenuHint: l10n.t(
      "Right-click a commit, or use its ⋯ button, for actions. On the keyboard, press Shift+F10."
    ),
    commitActions: l10n.t("Actions for commit {0}"),
    explainReset: l10n.t(
      "Soft and mixed keep your files. Hard discards uncommitted changes. The previous position stays in the reflog, so Recover Lost Commits can bring it back."
    ),
    explainDetachedHead: l10n.t(
      "You can build and test here. Create a branch from this commit to keep new work, or check out a branch to return."
    ),
    explainDeleteBranch: l10n.t(
      "The commits stay in the repository for a while. Recover Lost Commits lists the branch tip if you need it back."
    ),
    explainForcePush: l10n.t(
      "Anyone who already fetched the old history has to rebase their work onto the new one."
    ),
    explainInteractiveRebase: l10n.t(
      "Nothing changes until you start the rebase. If it stops on a conflict, the status strip offers Continue and Abort, and Abort restores the branch as it was."
    ),
    explainDropStash: l10n.t(
      "Branchwise keeps a dropped stash in the Safety Net for 30 days, so Undo can bring it back."
    ),
    forecastChecking: l10n.t("Checking for conflicts…"),
    forecastRebaseStop: l10n.t("Rebase would stop at {0}: conflicts in {1}"),
    forecastCherryPickStop: l10n.t("Cherry-pick would stop at {0}: conflicts in {1}"),
    forecastRevertStop: l10n.t("Revert would stop at {0}: conflicts in {1}"),
    forecastStopsHere: l10n.t("Would stop here: conflicts in {0}"),
    forecastRebaseEmpty: l10n.t("Rebase would stop at {0}: it would change nothing"),
    forecastCherryPickEmpty: l10n.t("Cherry-pick would stop at {0}: it would change nothing"),
    forecastRevertEmpty: l10n.t("Revert would stop at {0}: it would change nothing"),
    forecastStopsHereEmpty: l10n.t("Would stop here: this commit would change nothing"),
    forecastReplaysOne: l10n.t("Replays 1 commit cleanly"),
    forecastReplays: l10n.t("Replays {0} commits cleanly"),
    forecastRevertsOne: l10n.t("Reverts 1 commit cleanly"),
    forecastReverts: l10n.t("Reverts {0} commits cleanly"),
    forecastSkippedLimit: l10n.t("Conflict forecast skipped: too many commits"),
    forecastNeedsGit: l10n.t("Conflict forecast needs Git 2.40 or later")
  };
}
