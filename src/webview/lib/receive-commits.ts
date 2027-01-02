import { batch } from "@preact/signals";

import type { CommitPage, GitCommitNode } from "@/backend/types";
import { UNCOMMITTED_CHANGES } from "@/webview/constants";
import { closeCommitDetails } from "@/webview/lib/actions";
import { turnClock } from "@/webview/lib/clock";
import { historyActive } from "@/webview/lib/navigation";
import {
  commitHead,
  commitList,
  expandedCommit,
  moreCommitsAvailable,
  uncommittedChanges
} from "@/webview/lib/stores";
import { reuseRows, sameData } from "@/webview/utils/sameData";

/**
 * Whether a reload brought the row already shown. The row of uncommitted changes is dated with
 * the moment it was read, which nothing shows, so its date does not make it another row.
 */
function sameRow(a: GitCommitNode, b: GitCommitNode) {
  return a.hash === UNCOMMITTED_CHANGES
    ? sameData({ ...a, date: 0 }, { ...b, date: 0 })
    : sameData(a, b);
}

/** Take a page of graph rows for the branch on display in the selected repository. */
export function receiveCommits(page: CommitPage): void {
  // A refresh mostly brings the rows already shown, as after a file was saved: keeping those
  // very objects, and the list itself when nothing changed, leaves the table as it is.
  const commits = reuseRows(commitList.peek(), page.commits, sameRow);
  const expanded = expandedCommit.value;
  batch(() => {
    commitList.value = commits;
    commitHead.value = page.head;
    moreCommitsAvailable.value = page.moreCommitsAvailable;
    uncommittedChanges.value = page.uncommittedChanges;
    // The rows that stayed the same are not drawn again, but the ages they show have grown.
    turnClock();
    // Details stay open only while their row is still in the graph. Search results are other
    // rows, which the view itself checks against what it shows.
    if (
      expanded !== null &&
      !historyActive.peek() &&
      !commits.some((commit) => commit.hash === expanded)
    ) {
      closeCommitDetails();
    }
  });
}
