import type { ComponentChildren } from "preact";

import type { GitCommitNode, GitRef, GitResetMode } from "@/backend/types";
import { abbrevCommit } from "@/shared/string";
import { openCompare, openFixup } from "@/webview/components/history/HistoryTools";
import { chooseBisectCommit } from "@/webview/components/repository/BisectView";
import {
  hasStagedChanges,
  onCheckedOutLine,
  openAddStaged,
  openEditMessage
} from "@/webview/components/repository/EditCommit";
import { openHiddenBranches } from "@/webview/components/repository/HiddenBranches";
import { openInteractiveRebase, openRebase } from "@/webview/components/repository/RebaseEditor";
import { openTracking } from "@/webview/components/repository/RemoteManager";
import { ReplayForecastFor } from "@/webview/components/repository/ReplayForecast";
import { openSplitCommit } from "@/webview/components/repository/SplitCommit";
import { openAddWorktree } from "@/webview/components/repository/WorktreeManager";
import { Explain } from "@/webview/components/ui/Explain";
import { focusBranchInGraph } from "@/webview/lib/actions";
import { copyToClipboard } from "@/webview/lib/actions/clipboard";
import { openUrl } from "@/webview/lib/actions/open-url";
import { findEquivalentCommit } from "@/webview/lib/applied-commits";
import { closeDialog, openFormDialog } from "@/webview/lib/dialogs";
import {
  branchPage,
  branchReviewRequest,
  commitPage,
  type HostPage,
  pushedReviewRequest,
  remoteBranchReviewRequest,
  type ReviewRequest,
  tagPage
} from "@/webview/lib/host-links";
import { revealFolderTitle } from "@/webview/lib/platform";
import { openRemoteAction } from "@/webview/lib/remote-actions";
import { openAllCommitChanges, sendRepositoryAction } from "@/webview/lib/repository-actions";
import { repositoryState } from "@/webview/lib/repository-state";
import type { ShortcutId } from "@/webview/lib/shortcuts";
import { commitHead } from "@/webview/lib/stores";
import { patternLike } from "@/webview/lib/stores/hidden-branches.store";
import { branchWorktree, checkedOutElsewhere, type WorktreeMarker } from "@/webview/lib/worktrees";
import type { ContextMenuEntry } from "@/webview/types";
import { format } from "@/webview/utils/format";

/** The message of each loaded commit by its full hash, to describe the parents of a merge. */
export type CommitMessages = ReadonlyMap<string, string>;

type Entry = Exclude<ContextMenuEntry, null>;

/** The key of a commit row, matched against the source of an open menu or dialog. */
export function commitMenuSource(hash: string) {
  return "commit:" + hash;
}

/** The key of a branch or tag label. Every label of the same ref shares it. */
export function refMenuSource(gitRef: GitRef) {
  return `ref:${gitRef.type}:${gitRef.name}`;
}

/** The title of an entry that asks for more before it acts. */
function more(title: string) {
  return title + "…";
}

/** Put a divider between each group of entries and the next. A fresh array every time. */
function grouped(...groups: Array<Array<Entry>>): Array<ContextMenuEntry> {
  const entries: Array<ContextMenuEntry> = [];
  for (const group of groups) {
    if (entries.length > 0 && group.length > 0) {
      entries.push(null);
    }
    entries.push(...group);
  }
  return entries;
}

/** A hash or ref name inside a dialog question. */
function named(text: string) {
  return (
    <b>
      <i>{text}</i>
    </b>
  );
}

function currentBranch() {
  return <b>{window.l10n.labelCurrentBranch}</b>;
}

function withExplanation(question: Array<ComponentChildren>, explanation: string) {
  return (
    <>
      {question}
      <Explain>{explanation}</Explain>
    </>
  );
}

/**
 * The symbolic ref that names a remote's default branch, such as `origin/HEAD`. It is not a
 * branch of its own, so nothing that treats it as one is offered.
 */
function isRemoteHead(gitRef: GitRef) {
  return gitRef.type === "remote" && gitRef.name.endsWith("/HEAD");
}

function compareEntry(hash: string): Entry {
  return {
    title: window.l10n.compareWith,
    onClick: () => openCompare("HEAD", hash),
    looks: true
  };
}

function focusEntry(branch: string): Entry {
  return {
    title: window.l10n.focusThisBranch,
    onClick: () => focusBranchInGraph(branch),
    looks: true
  };
}

/**
 * The entry that opens `page` on its host, titled from `title` with the host's name. None when
 * the repository's host is not known.
 */
function hostEntry(title: string, page: HostPage | null, shortcut?: ShortcutId): Array<Entry> {
  if (page === null) {
    return [];
  }
  const entry: Entry = {
    title: title.replaceAll("{0}", () => page.host),
    onClick: () => void openUrl(page.url),
    looks: true
  };
  return [shortcut === undefined ? entry : { ...entry, shortcut }];
}

/** "Create Pull Request…" or "Create Merge Request…", by host. */
function reviewTitle(kind: ReviewRequest["kind"], push: boolean) {
  const l10n = window.l10n;
  if (kind === "github") {
    return more(push ? l10n.pushAndCreatePullRequest : l10n.createPullRequest);
  }
  return more(push ? l10n.pushAndCreateMergeRequest : l10n.createMergeRequest);
}

function openReviewEntry({ kind, url }: ReviewRequest): Entry {
  return { title: reviewTitle(kind, false), onClick: () => void openUrl(url), looks: true };
}

/**
 * The entry that proposes a local branch for review on its upstream's host. A branch without an
 * upstream, or whose upstream was deleted, is pushed first, through the push dialog with "set
 * upstream" ticked, and the page opens once the push has succeeded.
 */
function localReviewEntry(branch: string): Array<Entry> {
  const request = branchReviewRequest(repositoryState.peek(), branch);
  if (request === null) {
    return [];
  }
  if (!request.push) {
    return [openReviewEntry(request)];
  }
  return [
    {
      title: reviewTitle(request.kind, true),
      onClick: () =>
        openRemoteAction("push", branch, undefined, (remote, remoteBranch) => {
          const pushed = pushedReviewRequest(repositoryState.peek(), remote, remoteBranch);
          if (pushed !== null) {
            void openUrl(pushed.url);
          }
        })
    }
  ];
}

/** The entry that proposes a remote-tracking branch, such as `origin/topic`, for review. */
function remoteReviewEntry(name: string): Array<Entry> {
  const request = remoteBranchReviewRequest(repositoryState.peek(), name);
  return request === null ? [] : [openReviewEntry(request)];
}

function copyBranchEntry(name: string): Entry {
  return {
    title: window.l10n.copyBranchName,
    onClick: () => copyToClipboard(window.l10n.typeBranchName, name),
    looks: true
  };
}

/** Open the hidden-branch patterns with one for branches named like this one added. */
function hideLikeEntry(gitRef: GitRef): Entry {
  return {
    title: more(window.l10n.hideBranchesLikeThis),
    onClick: () => openHiddenBranches(patternLike(gitRef)),
    looks: true
  };
}

// Worktree menu

/** The key of a worktree's own label, as for a worktree on a detached HEAD. */
export function worktreeMenuSource(marker: WorktreeMarker) {
  return "worktree:" + marker.path;
}

/**
 * Open another worktree in a new window, or show its folder in the file manager. A worktree whose
 * folder is gone has nothing to open, so it gets neither.
 */
export function worktreeEntries(marker: WorktreeMarker): Array<Entry> {
  if (marker.change === "missing") {
    return [];
  }
  const { path } = marker;
  return [
    {
      title: window.l10n.openWorktreeWindow,
      onClick: () => sendRepositoryAction({ kind: "openWorktree", path })
    },
    {
      title: revealFolderTitle(),
      onClick: () => sendRepositoryAction({ kind: "revealWorktree", path })
    }
  ];
}

// Commit menu

/** Copy a commit ID. A notice, which a screen reader hears too, says once it is copied. */
function copyCommitId(id: string) {
  void copyToClipboard(window.l10n.typeCommitHash, id);
}

function addTag(hash: string) {
  openFormDialog({
    message: format(window.l10n.dialogAddTagTitle, named(abbrevCommit(hash))),
    inputs: [
      { kind: "ref", label: window.l10n.dialogAddTagName, value: "" },
      {
        kind: "select",
        label: window.l10n.dialogAddTagType,
        value: "annotated",
        options: [
          { label: window.l10n.dialogAddTagTypeAnnotated, value: "annotated" },
          { label: window.l10n.dialogAddTagTypeLightweight, value: "lightweight" }
        ]
      },
      {
        kind: "text",
        label: window.l10n.dialogAddTagMessage,
        value: "",
        placeholder: window.l10n.dialogAddTagOptional
      }
    ],
    action: window.l10n.dialogAddTagSubmit,
    source: commitMenuSource(hash),
    onSubmit: ([tagName, type, message]) => {
      // A lightweight tag has no message, whatever was left in the field.
      const lightweight = type === "lightweight";
      sendRepositoryAction({
        kind: "addTag",
        tagName,
        commitHash: hash,
        lightweight,
        message: lightweight ? "" : message
      });
    }
  });
}

function createBranch(hash: string) {
  openFormDialog({
    message: format(window.l10n.dialogCreateBranchTitle, named(abbrevCommit(hash))),
    inputs: [{ kind: "ref", value: "" }],
    action: window.l10n.dialogCreateBranchSubmit,
    source: commitMenuSource(hash),
    onSubmit: ([branchName]) =>
      sendRepositoryAction({ kind: "createBranch", branchName, commitHash: hash })
  });
}

export function checkoutCommit(hash: string) {
  openFormDialog({
    message: withExplanation(
      format(window.l10n.dialogCheckoutConfirm, named(abbrevCommit(hash))),
      window.l10n.explainDetachedHead
    ),
    inputs: [],
    action: window.l10n.checkout,
    source: commitMenuSource(hash),
    onSubmit: () => sendRepositoryAction({ kind: "checkoutCommit", commitHash: hash })
  });
}

/**
 * Cherry-pick or revert a commit. A merge has one change per parent, so the user picks the
 * parent (1-based, as Git's `--mainline` counts) that the change is taken against. The dialog
 * forecasts conflicts for an ordinary commit only, since a merge's depend on the parent chosen.
 */
function applyCommit(
  commit: GitCommitNode,
  messages: CommitMessages,
  kind: "cherrypickCommit" | "revertCommit"
) {
  const commitHash = commit.hash;
  const cherryPick = kind === "cherrypickCommit";
  const question = format(
    cherryPick ? window.l10n.dialogCherryPickConfirm : window.l10n.dialogRevertConfirm,
    named(abbrevCommit(commitHash))
  );
  const action = cherryPick ? window.l10n.dialogYesCherryPick : window.l10n.dialogYesRevert;
  const source = commitMenuSource(commitHash);

  if (commit.parentHashes.length < 2) {
    openFormDialog({
      message: (
        <>
          {question}
          <ReplayForecastFor
            query={{
              kind: "replayForecast",
              mode: cherryPick ? "pick" : "revert",
              onto: "HEAD",
              commits: [commitHash]
            }}
            operation={cherryPick ? "cherry-pick" : "revert"}
          />
        </>
      ),
      inputs: [],
      action,
      source,
      onSubmit: () => sendRepositoryAction({ kind, commitHash, parentIndex: 0 })
    });
    return;
  }

  const options = commit.parentHashes.map((parent, index) => {
    const summary = messages.get(parent);
    const short = abbrevCommit(parent);
    return {
      label: summary === undefined ? short : `${short}: ${summary}`,
      value: String(index + 1)
    };
  });
  openFormDialog({
    message: question,
    inputs: [{ kind: "select", value: "1", options }],
    action,
    source,
    onSubmit: ([parent]) => sendRepositoryAction({ kind, commitHash, parentIndex: Number(parent) })
  });
}

function mergeCommit(hash: string) {
  openFormDialog({
    message: format(window.l10n.dialogMergeConfirm, named(abbrevCommit(hash)), currentBranch()),
    inputs: [{ kind: "checkbox", label: window.l10n.dialogMergeNoFastForward, value: true }],
    action: window.l10n.dialogYesMerge,
    source: commitMenuSource(hash),
    onSubmit: ([createNewCommit]) =>
      sendRepositoryAction({ kind: "mergeCommit", commitHash: hash, createNewCommit })
  });
}

export function resetToCommit(hash: string) {
  openFormDialog({
    message: withExplanation(
      format(window.l10n.dialogResetConfirm, currentBranch(), named(abbrevCommit(hash))),
      window.l10n.explainReset
    ),
    inputs: [
      {
        kind: "select",
        value: "mixed",
        options: [
          { label: window.l10n.dialogResetSoft, value: "soft" },
          { label: window.l10n.dialogResetMixed, value: "mixed" },
          { label: window.l10n.dialogResetHard, value: "hard" }
        ]
      }
    ],
    action: window.l10n.dialogYesReset,
    source: commitMenuSource(hash),
    destructive: true,
    onSubmit: ([mode]) =>
      sendRepositoryAction({
        kind: "resetToCommit",
        commitHash: hash,
        resetMode: mode as GitResetMode
      })
  });
}

export function commitMenu(
  commit: GitCommitNode,
  messages: CommitMessages
): Array<ContextMenuEntry> {
  const { hash } = commit;
  const l10n = window.l10n;
  return grouped(
    [
      { title: more(l10n.addTag), onClick: () => addTag(hash), shortcut: "addTag" },
      {
        title: more(l10n.createBranch),
        onClick: () => createBranch(hash),
        shortcut: "createBranch"
      }
    ],
    [
      { title: more(l10n.checkout), onClick: () => checkoutCommit(hash), shortcut: "checkout" },
      {
        title: more(l10n.cherryPick),
        onClick: () => applyCommit(commit, messages, "cherrypickCommit"),
        shortcut: "cherryPick"
      },
      {
        title: more(l10n.revert),
        onClick: () => applyCommit(commit, messages, "revertCommit"),
        shortcut: "revert"
      }
    ],
    [
      { title: more(l10n.merge), onClick: () => mergeCommit(hash), shortcut: "merge" },
      { title: more(l10n.reset), onClick: () => resetToCommit(hash), shortcut: "reset" }
    ],
    // Rewriting: one commit in place, or the commits after this one.
    [
      // Editing in place rewrites the checked-out branch, so only its own commits offer it.
      ...(onCheckedOutLine(hash)
        ? [
            {
              title: more(l10n.editMessage),
              onClick: () => openEditMessage(hash),
              shortcut: "editMessage" as const
            },
            // A merge's changes are relative to more than one parent, so it has no single split.
            ...(commit.parentHashes.length < 2
              ? [{ title: more(l10n.splitCommit), onClick: () => openSplitCommit(hash) }]
              : []),
            ...(hasStagedChanges()
              ? [{ title: more(l10n.addStagedToCommit), onClick: () => openAddStaged(hash) }]
              : [])
          ]
        : []),
      // A fixup is made of what is staged, as the entry above is, and offered as it is.
      ...(hasStagedChanges()
        ? [{ title: more(l10n.createFixupMenu), onClick: () => openFixup(hash) }]
        : []),
      {
        title: more(l10n.interactiveRebase),
        onClick: () => openInteractiveRebase(hash),
        shortcut: "interactiveRebase"
      }
    ],
    // Looking: what the commit changed, and where else that is.
    [
      { title: l10n.openAllChanges, onClick: () => openAllCommitChanges(hash), looks: true },
      compareEntry(hash),
      // A commit of another branch may have been picked onto this one under another ID. A merge
      // has no single change to look for.
      ...(!onCheckedOutLine(hash) && commit.parentHashes.length < 2 && commitHead.value !== null
        ? [
            {
              title: l10n.findEquivalentCommit,
              onClick: () => findEquivalentCommit(hash),
              looks: true as const
            }
          ]
        : [])
    ],
    [
      { title: l10n.bisectChooseGood, onClick: () => chooseBisectCommit("good", hash) },
      { title: l10n.bisectChooseBad, onClick: () => chooseBisectCommit("bad", hash) }
    ],
    // Taking the commit elsewhere: its page on the host, its ID on the clipboard.
    [
      ...hostEntry(l10n.openCommitOnHost, commitPage(repositoryState.peek(), hash), "openOnHost"),
      {
        title: l10n.copyCommitHash,
        onClick: () => copyCommitId(hash),
        shortcut: "copyFullId",
        looks: true
      },
      {
        title: l10n.copyShortCommitHash,
        onClick: () => copyCommitId(abbrevCommit(hash)),
        shortcut: "copyShortId",
        looks: true
      }
    ]
  );
}

// Ref menus

/** Check out a local branch now, or ask how to check out a remote one. Tags are ignored. */
export function checkoutBranchAction(gitRef: GitRef) {
  if (gitRef.type === "head") {
    sendRepositoryAction({ kind: "checkoutBranch", branchName: gitRef.name, remoteBranch: null });
  } else if (gitRef.type === "remote" && !isRemoteHead(gitRef)) {
    openRemoteAction("checkout", "", gitRef.name);
  }
}

function renameBranch(gitRef: GitRef) {
  const oldName = gitRef.name;
  openFormDialog({
    message: format(window.l10n.dialogRenameBranchTitle, named(oldName)),
    inputs: [{ kind: "ref", value: oldName }],
    action: window.l10n.dialogRenameBranchSubmit,
    source: refMenuSource(gitRef),
    onSubmit: ([newName]) => {
      if (newName === oldName) {
        closeDialog();
        return;
      }
      sendRepositoryAction({ kind: "renameBranch", oldName, newName });
    }
  });
}

function deleteBranch(gitRef: GitRef) {
  openFormDialog({
    message: withExplanation(
      format(window.l10n.dialogDeleteConfirm, window.l10n.labelBranch, named(gitRef.name)),
      window.l10n.explainDeleteBranch
    ),
    inputs: [{ kind: "checkbox", label: window.l10n.dialogDeleteForceDelete, value: false }],
    action: window.l10n.deleteBranch,
    source: refMenuSource(gitRef),
    destructive: true,
    onSubmit: ([forceDelete]) =>
      sendRepositoryAction({ kind: "deleteBranch", branchName: gitRef.name, forceDelete })
  });
}

function mergeBranch(gitRef: GitRef) {
  openFormDialog({
    message: format(window.l10n.dialogMergeConfirm, named(gitRef.name), currentBranch()),
    inputs: [{ kind: "checkbox", label: window.l10n.dialogMergeNoFastForward, value: true }],
    action: window.l10n.dialogYesMerge,
    source: refMenuSource(gitRef),
    onSubmit: ([createNewCommit]) =>
      sendRepositoryAction({ kind: "mergeBranch", branchName: gitRef.name, createNewCommit })
  });
}

function deleteTag(gitRef: GitRef) {
  openFormDialog({
    message: format(window.l10n.dialogDeleteConfirm, window.l10n.labelTag, named(gitRef.name)),
    inputs: [],
    action: window.l10n.deleteTag,
    source: refMenuSource(gitRef),
    destructive: true,
    onSubmit: () => sendRepositoryAction({ kind: "deleteTag", tagName: gitRef.name })
  });
}

function localBranchMenu(gitRef: GitRef, isHeadBranch: boolean) {
  const { name } = gitRef;
  const fullName = "refs/heads/" + name;
  const l10n = window.l10n;
  const upstream = { title: more(l10n.configureUpstream), onClick: () => openTracking(name) };
  const worktree = { title: more(l10n.addWorktree), onClick: () => openAddWorktree(fullName) };
  const push = { title: more(l10n.pushBranch), onClick: () => openRemoteAction("push", name) };
  const rename = { title: more(l10n.renameBranch), onClick: () => renameBranch(gitRef) };

  // Git neither checks out nor deletes a branch that another worktree has checked out.
  const elsewhere = checkedOutElsewhere(name);
  // What is done with the branch, the commonest first. Checking out, merging, rebasing onto or
  // deleting the checked-out branch has nothing to do; pulling into it is offered instead.
  const act: Array<Entry> = isHeadBranch
    ? [{ title: more(l10n.pullBranch), onClick: () => openRemoteAction("pull", name) }, push]
    : [
        ...(elsewhere
          ? []
          : [{ title: l10n.checkoutBranch, onClick: () => checkoutBranchAction(gitRef) }]),
        { title: more(l10n.merge), onClick: () => mergeBranch(gitRef), shortcut: "merge" },
        { title: more(l10n.rebaseOnto), onClick: () => openRebase(fullName), shortcut: "rebase" }
      ];
  // What is done to the branch itself, deleting it last.
  const manage: Array<Entry> = isHeadBranch
    ? [upstream, rename, worktree]
    : [
        push,
        upstream,
        rename,
        worktree,
        ...(elsewhere
          ? []
          : [{ title: more(l10n.deleteBranch), onClick: () => deleteBranch(gitRef) }])
      ];
  const held = branchWorktree(name);
  // Looking comes first: the entry under the pointer when the menu opens changes nothing.
  return grouped(
    [focusEntry(name), compareEntry(gitRef.hash)],
    act,
    manage,
    held === undefined ? [] : worktreeEntries(held),
    [
      ...hostEntry(l10n.openBranchOnHost, branchPage(repositoryState.peek(), name)),
      ...localReviewEntry(name),
      copyBranchEntry(name),
      hideLikeEntry(gitRef)
    ]
  );
}

function remoteBranchMenu(gitRef: GitRef) {
  const { name } = gitRef;
  const fullName = "refs/remotes/" + name;
  const l10n = window.l10n;
  const rebase: Entry = {
    title: more(l10n.rebaseOnto),
    onClick: () => openRebase(fullName),
    shortcut: "rebase"
  };
  const worktree = { title: more(l10n.addWorktree), onClick: () => openAddWorktree(fullName) };
  const fetch = { title: more(l10n.fetch), onClick: () => openRemoteAction("fetch", "", name) };

  if (isRemoteHead(gitRef)) {
    return grouped(
      [compareEntry(gitRef.hash)],
      [rebase],
      [fetch, worktree],
      [copyBranchEntry(name)]
    );
  }
  // In the order of a local branch's menu: looking, then acting, then the branch itself.
  return grouped(
    [focusEntry("remotes/" + name), compareEntry(gitRef.hash)],
    [{ title: more(l10n.checkoutBranch), onClick: () => checkoutBranchAction(gitRef) }, rebase],
    [
      fetch,
      worktree,
      {
        title: more(l10n.deleteRemoteBranch),
        onClick: () => openRemoteAction("branchDelete", "", name)
      }
    ],
    [...remoteReviewEntry(name), copyBranchEntry(name), hideLikeEntry(gitRef)]
  );
}

function tagMenu(gitRef: GitRef) {
  const { name } = gitRef;
  const l10n = window.l10n;
  return grouped(
    [compareEntry(gitRef.hash)],
    [
      { title: more(l10n.pushTag), onClick: () => openRemoteAction("tagPush", name) },
      { title: more(l10n.deleteTag), onClick: () => deleteTag(gitRef) },
      { title: more(l10n.deleteRemoteTag), onClick: () => openRemoteAction("tagDelete", name) }
    ],
    [
      ...hostEntry(l10n.openTagOnHost, tagPage(repositoryState.peek(), name)),
      {
        title: l10n.copyTagName,
        onClick: () => copyToClipboard(window.l10n.typeTagName, name),
        looks: true
      }
    ]
  );
}

/** The menu of a branch or tag label. `isHeadBranch` marks the checked-out local branch. */
export function refMenu(gitRef: GitRef, isHeadBranch: boolean): Array<ContextMenuEntry> {
  switch (gitRef.type) {
    case "head":
      return localBranchMenu(gitRef, isHeadBranch);
    case "remote":
      return remoteBranchMenu(gitRef);
    case "tag":
      return tagMenu(gitRef);
  }
}
