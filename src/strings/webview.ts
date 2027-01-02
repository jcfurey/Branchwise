import * as l10n from "@vscode/l10n";

import { getHistoryLocalizedStrings } from "./history";
import { getRepositoryLocalizedStrings } from "./repository";
import { getWorkflowLocalizedStrings } from "./workflow";

/**
 * Every string the Branchwise page shows, resolved into the display language.
 *
 * The page cannot load translations itself, so its host calls this function and sends the
 * resulting object in its answer to the `webview.initialize` RPC. The page keeps it as
 * `window.l10n` and reads each string by its property name.
 *
 * The repository, history and workflow tables are spread in first, then the entries below.
 *
 * `pnpm run l10n:export` collects the strings to translate by finding each literal passed to
 * `l10n.t`, so a string the page shows has to be declared, as a plain literal, in this
 * table or one of the other three.
 */
export function getWebviewLocalizedStrings() {
  return {
    ...getRepositoryLocalizedStrings(),
    ...getHistoryLocalizedStrings(),
    ...getWorkflowLocalizedStrings(),

    // Header pickers, toolbar and the graph's own controls
    repo: l10n.t("Repository"),
    branch: l10n.t("Branch"),
    branchDisplay: l10n.t("View"),
    filterToBranch: l10n.t("Filter to branch"),
    focusDirectHistory: l10n.t("Focus direct history"),
    focusAllAncestors: l10n.t("Focus all ancestors"),
    branchFocus: l10n.t("Focus: {0}"),
    focusThisBranch: l10n.t("Focus This Branch"),
    focusBadge: l10n.t("Focus"),
    focusPausedBadge: l10n.t("Paused"),
    branchFocusPaused: l10n.t("Focus paused: {0}"),
    focusPausedHint: l10n.t("All colours restored. Resume to focus the same branch."),
    pauseBranchFocus: l10n.t("Pause focus"),
    resumeBranchFocus: l10n.t("Resume focus"),
    focusDimming: l10n.t("Dimming"),
    focusDimmingSubtle: l10n.t("Subtle"),
    focusDimmingStrong: l10n.t("Strong"),
    clearBranchFocus: l10n.t("Clear focus"),
    loadingBranchFocus: l10n.t("Loading branch focus…"),
    branchFocusUnavailable: l10n.t("Branch focus unavailable. Refresh or select another branch."),
    focusDirectHint: l10n.t(
      "Direct history: full colour · Merged history: muted · Other commits: grey"
    ),
    focusAncestorsHint: l10n.t("All ancestors: full colour · Other commits: grey"),
    // After the message of a commit without a branch label: "on main". {0} is a branch name.
    nearestBranch: l10n.t("on {0}"),
    nearestBranchTitle: l10n.t("Nearest branch containing this commit: {0}"),
    showRemoteBranches: l10n.t("Show Remote Branches in Graph"),
    refresh: l10n.t("Refresh"),
    retry: l10n.t("Retry"),
    unableToLoadRepositories: l10n.t("Unable to load repositories: {0}"),
    close: l10n.t("Close"),
    loadMore: l10n.t("Load Older Commits"),
    showAll: l10n.t("All branches"),
    // {0} is the picker's own label: Repository, Branch or View.
    filterPlaceholder: l10n.t("{0}: type to filter…"),
    noResultsFound: l10n.t("Nothing matches this filter."),

    // Commit table headers. All but the last two also name their column in "Resize {0} column".
    graph: l10n.t("Graph"),
    scrollGraphHorizontally: l10n.t("Scroll graph horizontally"),
    revealSelectedLane: l10n.t("Reveal selected lane"),
    resizeColumn: l10n.t("Resize {0} column"),
    description: l10n.t("Message"),
    date: l10n.t("Date"),
    author: l10n.t("Author"),
    commit: l10n.t("ID"),
    // The Settings & Tools entry, followed by "…", that opens the dialog below.
    columns: l10n.t("Columns"),
    columnsDialog: l10n.t(
      "Columns to show in the graph. The graph and the message are always shown. You can also right-click the column headings."
    ),
    // The optional column of lines added and deleted, shown as "+12 −3".
    changesColumn: l10n.t("Changes"),
    // A commit's change counts: {0}, {1} and {2} are the three phrases below, in that order.
    changesSummary: l10n.t("{0}, {1}, {2}"),
    filesChanged: l10n.t("{0} file changed"),
    filesChangedPlural: l10n.t("{0} files changed"),
    insertions: l10n.t("{0} insertion"),
    insertionsPlural: l10n.t("{0} insertions"),
    deletions: l10n.t("{0} deletion"),
    deletionsPlural: l10n.t("{0} deletions"),
    // The hover card while a commit's change counts are read.
    loadingChanges: l10n.t("Counting changes…"),

    // Pages shown instead of the graph
    noCommits: l10n.t("This repository has no commits yet"),
    createFirstCommit: l10n.t("The graph appears here once you make the first commit."),
    noRepo: l10n.t("No Git repository found in the open folders"),
    // The title of VS Code's own git.init command, which the button runs.
    initializeRepo: l10n.t("Initialize Repository"),
    unableToInitializeRepo: l10n.t("Unable to create a Git repository: {0}"),
    // The titles of VS Code's own git.clone and File > Open Folder, which the other buttons run.
    cloneRepo: l10n.t("Clone Repository…"),
    unableToCloneRepo: l10n.t("Unable to clone a Git repository: {0}"),
    openFolder: l10n.t("Open Folder…"),
    unableToOpenFolder: l10n.t("Unable to open a folder: {0}"),

    // Error dialog titles. The reason, when there is one, is shown under the title.
    unableToLoad: l10n.t("Unable to load the graph"),
    unableToLoadCommitDetails: l10n.t("Unable to load the commit's files and message"),
    // {0} is typeCommitHash, typeTagName, typeBranchName or errorDetails.
    unableToCopyToClipboard: l10n.t("Unable to copy the {0} to the clipboard"),
    unableToViewDiff: l10n.t("Unable to open this file's changes"),
    unableToAddTag: l10n.t("Unable to create the tag"),
    unableToCheckoutBranch: l10n.t("Unable to check out the branch"),
    unableToCheckoutCommit: l10n.t("Unable to check out the commit"),
    unableToCherryPick: l10n.t("Unable to cherry-pick the commit"),
    unableToCreateBranch: l10n.t("Unable to create the branch"),
    unableToDeleteBranch: l10n.t("Unable to delete the branch"),
    unableToDeleteTag: l10n.t("Unable to delete the tag"),
    unableToMergeBranch: l10n.t("Unable to merge the branch"),
    unableToMergeCommit: l10n.t("Unable to merge the commit"),
    unableToPushTag: l10n.t("Unable to push the tag"),
    unableToRenameBranch: l10n.t("Unable to rename the branch"),
    unableToReset: l10n.t("Unable to reset the current branch"),
    unableToRevert: l10n.t("Unable to revert the commit"),
    // {0} is the web address.
    unableToOpenUrl: l10n.t("Unable to open {0}"),
    // The tooltip of a disabled submit button; {0} is that button's label.
    invalidCharacters: l10n.t("Git does not accept this name, so {0} is unavailable."),

    // A window beside an editor that shows the repository and changes nothing
    readOnly: l10n.t("Read-only"),
    readOnlyWindow: l10n.t(
      "This window only shows the repository. Change it in your editor or a terminal."
    ),

    // Remote actions
    fetch: l10n.t("Fetch"),
    pushBranch: l10n.t("Push Branch"),
    pullBranch: l10n.t("Pull Branch"),
    remote: l10n.t("Remote"),
    remoteBranch: l10n.t("Remote Branch"),
    allRemotes: l10n.t("All Remotes"),
    setUpstream: l10n.t("Set as upstream branch"),
    pruneRemoteBranches: l10n.t("Prune deleted remote branches"),
    loadingRemotes: l10n.t("Loading remotes"),
    fetching: l10n.t("Fetching"),
    unableToLoadRemotes: l10n.t("Unable to load remotes"),
    unableToFetch: l10n.t("Unable to fetch"),
    noRemotesConfigured: l10n.t("No remotes configured. Add a remote to this repository first."),
    remoteNotConfigured: l10n.t("The remote for '{0}' is no longer configured."),
    dialogFetchTitle: l10n.t("Fetch updates from a remote:"),
    dialogPushBranchTitle: l10n.t("Push branch {0} to a remote:"),
    dialogPullBranchTitle: l10n.t("Pull into branch {0} (fast-forward only):"),

    // Commit, branch and tag menus. Entries that open a dialog get "…" from the menu code.
    // Most of these labels also name the running or finished operation in Git Activity.
    addTag: l10n.t("Create Tag"),
    createBranch: l10n.t("Create Branch"),
    checkout: l10n.t("Check Out"),
    cherryPick: l10n.t("Cherry-pick"),
    revert: l10n.t("Revert"),
    merge: l10n.t("Merge into Current Branch"),
    reset: l10n.t("Reset Current Branch to This Commit"),
    copyCommitHash: l10n.t("Copy Commit ID"),
    moreRefs: l10n.t("More branches and tags: {0}"),
    copyShortCommitHash: l10n.t("Copy Short Commit ID"),
    copyCommitHashShort: l10n.t("Copy Short ID"),
    copyCommitHashFull: l10n.t("Copy Full ID"),
    copiedToClipboard: l10n.t("Copied"),
    commitUnpushed: l10n.t("Not pushed: no remote branch has this commit yet"),
    commitUnpulled: l10n.t("Not pulled: only the tracked remote branch has this commit"),
    conflictForecast: l10n.t("Merging this branch into {0} would conflict in:"),
    conflictForecastMore: l10n.t("and {0} more files"),
    conflictForecastMoreOne: l10n.t("and 1 more file"),
    // A remote branch: {0} is the checked-out branch, then the files follow, one per line.
    teamConflictForecast: l10n.t("Would conflict with your branch {0} in:"),
    // {0} is the committer's name, {1} how long ago, such as "2 days ago".
    lastCommitBy: l10n.t("Last commit by {0}, {1}"),
    teamOverlapOne: l10n.t("1 teammate's branch would conflict with yours"),
    teamOverlapMany: l10n.t("{0} teammates' branches would conflict with yours"),
    teamOverlapTitle: l10n.t("Remote branches that would conflict with {0}"),
    teamOverlapHint: l10n.t(
      "Recent work on the remote that would not merge cleanly into your branch. Choose a branch to show it in the graph."
    ),
    // Parts of the summary a screen reader reads for a commit row, after its subject, author and
    // age, joined with commas: "…, merge of 2 parents, unpushed, branch main, tag v1.0".
    rowHead: l10n.t("checked out"),
    rowMergeOf: l10n.t("merge of {0} parents"),
    rowUnpushed: l10n.t("unpushed"),
    rowUnpulled: l10n.t("unpulled"),
    rowConflictsWith: l10n.t("has conflicts with {0}"),
    rowBranch: l10n.t("branch {0}"),
    rowRemote: l10n.t("remote branch {0}"),
    rowTag: l10n.t("tag {0}"),
    copyTagName: l10n.t("Copy Tag Name"),
    copyBranchName: l10n.t("Copy Branch Name"),
    deleteTag: l10n.t("Delete Local Tag"),
    pushTag: l10n.t("Push Tag to Remote"),
    checkoutBranch: l10n.t("Check Out Branch"),
    renameBranch: l10n.t("Rename Branch"),
    deleteBranch: l10n.t("Delete Local Branch"),
    // {0} is the name of the repository's host, GitHub or GitLab.
    openCommitOnHost: l10n.t("Open Commit on {0}"),
    openBranchOnHost: l10n.t("Open Branch on {0}"),
    openTagOnHost: l10n.t("Open Tag on {0}"),
    // Open the host's page for proposing the branch: a pull request on GitHub, a merge request
    // on GitLab. The "Push and" forms push a branch without an upstream first.
    createPullRequest: l10n.t("Create Pull Request"),
    createMergeRequest: l10n.t("Create Merge Request"),
    pushAndCreatePullRequest: l10n.t("Push and Create Pull Request"),
    pushAndCreateMergeRequest: l10n.t("Push and Create Merge Request"),

    // Keyboard shortcuts: the sheet's title, groups and descriptions. Menu titles name the rest.
    keyboardShortcuts: l10n.t("Keyboard Shortcuts"),
    shortcutGroupNavigation: l10n.t("Navigation"),
    shortcutGroupCommit: l10n.t("Commit actions"),
    shortcutGroupPanels: l10n.t("Panels"),
    shortcutKeysColumn: l10n.t("Keys"),
    shortcutActionColumn: l10n.t("Action"),
    shortcutMove: l10n.t("Move to the previous or next commit"),
    shortcutPage: l10n.t("Move up or down by a screenful of commits"),
    shortcutFirstLast: l10n.t("Move to the first or last loaded commit"),
    shortcutExtendSelection: l10n.t("Move and add the commits passed to the selection"),
    shortcutSelect: l10n.t("Select or deselect the commit; with Shift, select a range"),
    shortcutDetails: l10n.t("Open or close the commit's details"),
    shortcutClose: l10n.t("Close the details, a dialog or a menu"),
    shortcutMenu: l10n.t("Open the commit's menu"),
    shortcutSheet: l10n.t("Show keyboard shortcuts"),
    shortcutOpenOnHost: l10n.t("Open Commit on GitHub or GitLab"),
    shortcutRowHint: l10n.t("These keys act on the commit row that has focus."),
    shortcutsOff: l10n.t(
      "Single keys are turned off. Turn on the branchwise.singleKeyShortcuts setting to use them."
    ),
    // Announced, not shown, when a key's action does not apply to the focused row.
    shortcutUnavailable: l10n.t("Not available here: {0}"),

    // What a failed copy was copying, inserted mid-sentence into unableToCopyToClipboard
    typeCommitHash: l10n.t("commit ID"),
    typeTagName: l10n.t("tag name"),
    typeBranchName: l10n.t("branch name"),

    // Noun phrases inserted into the deletion, merge and reset questions
    labelTag: l10n.t("local tag"),
    labelBranch: l10n.t("local branch"),
    labelCurrentBranch: l10n.t("the current branch"),
    // A line of the tooltip on the checked-out branch's label
    tooltipCurrentBranch: l10n.t("Current branch"),

    // Dialogs opened from the menus. Hashes and ref names in {n} are shown bold italic.
    dialogAddTagTitle: l10n.t("Create a tag on commit {0}"),
    dialogAddTagName: l10n.t("Tag name"),
    dialogAddTagType: l10n.t("Tag type"),
    dialogAddTagMessage: l10n.t("Message"),
    dialogAddTagTypeAnnotated: l10n.t("Annotated (records tagger, date and message)"),
    dialogAddTagTypeLightweight: l10n.t("Lightweight (name only; the message is ignored)"),
    dialogAddTagOptional: l10n.t("Optional"),
    dialogAddTagSubmit: l10n.t("Create Tag"),
    dialogCreateBranchTitle: l10n.t(
      "Enter a name for a new branch at commit {0} (the branch is not checked out):"
    ),
    dialogCreateBranchSubmit: l10n.t("Create Branch"),
    dialogCheckoutRemoteTitle: l10n.t(
      "Enter a local branch name for {0}. Existing branches will be fast-forwarded when possible:"
    ),
    dialogCheckoutConfirm: l10n.t(
      "Check out commit {0}? This detaches HEAD: no branch will be checked out, and new commits will not be on any branch."
    ),
    dialogCherryPickConfirm: l10n.t(
      "Cherry-pick commit {0}? Its changes are applied to the current branch as a new commit."
    ),
    dialogRevertConfirm: l10n.t(
      "Revert commit {0}? A new commit that undoes its changes is added to the current branch."
    ),
    // {1} is labelCurrentBranch.
    dialogMergeConfirm: l10n.t("Merge {0} into {1}?"),
    dialogMergeNoFastForward: l10n.t("Always record a merge commit (no fast-forward)"),
    // {0} is labelCurrentBranch.
    dialogResetConfirm: l10n.t("Reset {0} to commit {1}?"),
    dialogResetSoft: l10n.t("Soft: keep all changes, and stage those of the commits left behind"),
    dialogResetMixed: l10n.t("Mixed: keep all changes, but unstage them"),
    dialogResetHard: l10n.t(
      "Hard: discard uncommitted changes to tracked files; untracked files stay"
    ),
    // {0} is labelBranch or labelTag.
    dialogDeleteConfirm: l10n.t("Delete {0} {1}?"),
    dialogDeleteForceDelete: l10n.t("Delete even if its commits are not merged (force)"),
    dialogRenameBranchTitle: l10n.t("Enter a new name for branch {0}:"),
    dialogRenameBranchSubmit: l10n.t("Rename Branch"),
    dialogYesCherryPick: l10n.t("Cherry-pick"),
    dialogYesRevert: l10n.t("Revert"),
    dialogYesMerge: l10n.t("Merge"),
    dialogYesReset: l10n.t("Reset"),
    dialogCancel: l10n.t("Cancel"),
    dialogDismiss: l10n.t("Dismiss"),
    discardChangesQuestion: l10n.t("Discard your changes?"),
    keepEditing: l10n.t("Keep Editing"),
    discardChanges: l10n.t("Discard"),

    // Relative dates come from Intl.RelativeTimeFormat in the page (src/webview/utils/date.ts),
    // so this table declares no time units.

    // Commit details. The value takes the place of {0}; the text before it, separator
    // included, is shown bold as the line's label.
    detailCommit: l10n.t("Commit ID: {0}"),
    detailParents: l10n.t("Parent commits: {0}"),
    detailAuthor: l10n.t("Author: {0}"),
    detailDate: l10n.t("Date: {0}"),
    detailCommitter: l10n.t("Committer: {0}"),
    detailSignature: l10n.t("Signature: {0}"),
    // The pane that holds the details when the commitDetailsPosition setting docks them below or
    // beside the graph, and the bar between the two that resizes it.
    detailsPane: l10n.t("Commit details"),
    resizeDetailsPane: l10n.t("Resize commit details"),

    // The branches and tags that contain the commit, loaded after the rest of the details.
    // {0} is a tag, shown as a button that selects its commit.
    checkingRefs: l10n.t("Checking…"),
    detailContainedIn: l10n.t("Contained in:"),
    moreBranches: l10n.t("and {0} more"),
    firstReleasedIn: l10n.t("First released in {0}"),
    laterTag: l10n.t("also in {0} later tag"),
    laterTags: l10n.t("also in {0} later tags"),
    followsTag: l10n.t("Follows {0}"),
    focusBranchChip: l10n.t("Focus {0} in the graph"),
    selectTaggedCommit: l10n.t("Select the commit tagged {0}"),

    // Applied commits: a commit of the focused branch whose change the checked-out branch has
    // already, as after a cherry-pick. "applied" is the short mark on its row. {0} is the
    // checked-out branch, {1} the short ID of its commit with the same change, {2} that
    // commit's subject.
    appliedMark: l10n.t("applied"),
    appliedAs: l10n.t("Already in {0} as {1}: {2}"),
    appliedSomewhere: l10n.t("Already in {0}"),
    rowApplied: l10n.t("already in {0}"),
    findEquivalentCommit: l10n.t("Find Equivalent Commit"),
    // {0} is the short ID of the commit looked for, {1} the checked-out branch.
    equivalentNotFound: l10n.t("No commit on {1} makes the same change as {0}."),
    equivalentNotFoundLimited: l10n.t(
      "None of the newest commits on {1} that change the same files makes the same change as {0}. Older commits were not compared."
    ),
    equivalentOnBranch: l10n.t("{0} is on {1} already."),

    // Commit signatures: the mark on a signed commit's row, then the verdicts in its details.
    // {0} in signatureGoodBy and signatureSigner is the signer's name, or an SSH principal such
    // as an email address. "gpg.ssh.allowedSignersFile" is a Git setting and stays as it is.
    signedCommit: l10n.t("Signed — open the details to verify"),
    signatureChecking: l10n.t("Checking the signature…"),
    signatureGoodBy: l10n.t("Good signature by {0}"),
    signatureGood: l10n.t("Good signature"),
    signatureUntrusted: l10n.t("Good signature from a key that is not trusted"),
    signatureBad: l10n.t("Bad signature"),
    signatureExpired: l10n.t("Expired signature"),
    signatureExpiredKey: l10n.t("Signed with an expired key"),
    signatureRevoked: l10n.t("Signed with a revoked key"),
    signatureUnchecked: l10n.t("Signature can't be checked"),
    signatureUnsigned: l10n.t("Unsigned"),
    signatureSigner: l10n.t("Signer: {0}"),
    // {0} is the start of the key's fingerprint.
    signatureKey: l10n.t("Key {0}"),
    // {0} is one of the trust levels below.
    signatureTrust: l10n.t("Trust: {0}"),
    trustNever: l10n.t("never"),
    trustMarginal: l10n.t("marginal"),
    trustFully: l10n.t("full"),
    trustUltimate: l10n.t("ultimate"),
    signatureMissingKey: l10n.t("The key that made it is not available here."),
    // {0} is the program's name: gpg, gpgsm or ssh-keygen.
    signatureNoProgram: l10n.t("Git could not start {0} to check it."),
    signatureAllowedSigners: l10n.t("Set gpg.ssh.allowedSignersFile to check SSH signatures."),
    signatureTimeout: l10n.t("The check took too long and was stopped."),
    signatureUnreadable: l10n.t("Git could not read the signature."),

    // Drag and drop onto branch labels. Each action names what the drop offers, beside the
    // pointer; each hint says why a branch refuses the drop.
    // {0} is a short commit ID, {1} the checked-out branch.
    dropCherryPick: l10n.t("Cherry-pick {0} onto {1}"),
    // {0} is the dragged branch, {1} the branch it was dropped on.
    dropMerge: l10n.t("Merge {0} into {1}"),
    dropRebase: l10n.t("Rebase {0} onto {1}"),
    // {0} is the branch the commit was dragged over.
    dropCherryPickCheckout: l10n.t(
      "Check out {0} first: a cherry-pick applies to the checked-out branch"
    ),
    // {0} is the branch dragged over, {1} the dragged branch.
    dropMergeOrRebaseCheckout: l10n.t(
      "Check out {0} to merge {1} into it, or check out {1} to rebase it onto {0}"
    ),
    // {0} is the dragged branch, {1} the remote branch dragged over.
    dropRebaseCheckout: l10n.t("Check out {0} to rebase it onto {1}"),

    // Uncommitted changes. {0} is the number of changed paths; the singular is used for 1.
    uncommittedChange: l10n.t("Uncommitted changes in {0} file"),
    uncommittedChanges: l10n.t("Uncommitted changes in {0} files"),
    viewWorkingTreeChanges: l10n.t("Click or press Enter to view uncommitted changes."),
    workingTreeHint: l10n.t(
      "Select a file to view its changes. Conflicted files open the merge editor."
    ),
    unstagedChanges: l10n.t("Unstaged Changes"),
    stagedChanges: l10n.t("Staged Changes"),
    untrackedFiles: l10n.t("Untracked Files"),
    nestedRepository: l10n.t("nested repository"),
    conflicts: l10n.t("Conflicts"),
    noWorkingTreeChanges: l10n.t("No uncommitted changes."),
    openSourceControl: l10n.t("Open Source Control"),

    // Tooltips in a commit's file tree. The line counts pick the singular when {0} is 1.
    tooltipBinaryFile: l10n.t("Git has no text diff for this file, so there is nothing to open."),
    tooltipRenamedTo: l10n.t("Renamed from {0} to {1}"),
    tooltipAddition: l10n.t("{0} line added"),
    tooltipAdditions: l10n.t("{0} lines added"),
    tooltipDeletion: l10n.t("{0} line deleted"),
    tooltipDeletions: l10n.t("{0} lines deleted"),
    // What each status letter in a commit's file tree stands for: A, M, D, R, C, T and U.
    changeAdded: l10n.t("Added"),
    changeModified: l10n.t("Modified"),
    changeDeleted: l10n.t("Deleted"),
    changeRenamed: l10n.t("Renamed"),
    changeCopied: l10n.t("Copied"),
    changeTypeChanged: l10n.t("Type changed"),
    changeUnmerged: l10n.t("Unmerged"),

    // The commit details' file list shows the files the commit changed (comparedFiles) or, with
    // allFiles, every file of the commit's tree; fileListShows names that choice.
    allFiles: l10n.t("All Files"),
    fileListShows: l10n.t("Files to list"),
    filterFiles: l10n.t("Filter by path"),
    showMoreFiles: l10n.t("Show More"),
    noMatchingFiles: l10n.t("No files match."),
    unableToListFiles: l10n.t("Unable to list the files: {0}"),
    // {0} is how many files are listed, the most the list ever holds.
    allFilesLimited: l10n.t("This commit has more files than the first {0} listed here."),
    symbolicLink: l10n.t("Symbolic link"),
    // {0} is the short ID of the commit the submodule records.
    submoduleAt: l10n.t("Submodule at {0}"),
    openCurrentFile: l10n.t("Open Current Version"),
    copyPath: l10n.t("Copy Path"),
    // What Copy Path copies, named in the message when the copy fails.
    typeFilePath: l10n.t("file path")
  };
}

export type LocalizedStrings = ReturnType<typeof getWebviewLocalizedStrings>;
