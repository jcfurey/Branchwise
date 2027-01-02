import { batch } from "@preact/signals";

import type { BranchList } from "@/backend/types";
import { SHOW_ALL_BRANCHES } from "@/webview/constants";
import { selectBranch } from "@/webview/lib/actions";
import { savedFocusBranch } from "@/webview/lib/navigation";
import { branchDisplay, branchList, headBranch, selectedBranch } from "@/webview/lib/stores";
import { getWebviewConfig } from "@/webview/lib/webview-config";
import type { CommitBranchType } from "@/webview/types";

/**
 * Take the branch list of `repo`, the selected repository, and choose another branch when the one chosen
 * is not in it (or none is chosen yet).
 */
export function receiveBranches(repo: string, { branches, head }: BranchList): void {
  batch(() => {
    branchList.value = branches;
    headBranch.value = head;
  });

  const current = selectedBranch.value;
  if (current === SHOW_ALL_BRANCHES || (current !== undefined && branches.includes(current))) {
    return;
  }
  selectBranch(replacementBranch(repo, current, branches, head));
}

/** What to show in place of `current`, which is not among `branches`. */
function replacementBranch(
  repo: string,
  current: string | undefined,
  branches: Array<string>,
  head: string | null
): CommitBranchType {
  const headOrAll = head ?? SHOW_ALL_BRANCHES;
  if (branchDisplay.value === "filter") {
    return getWebviewConfig().showCurrentBranchByDefault ? headOrAll : SHOW_ALL_BRANCHES;
  }
  // Just after a switch, a focus mode returns to the target saved for this repository if it is
  // still there. A target that disappeared while in view gives way to HEAD instead.
  if (current === undefined) {
    const saved = savedFocusBranch(repo);
    if (saved === SHOW_ALL_BRANCHES || (saved !== undefined && branches.includes(saved))) {
      return saved;
    }
  }
  return headOrAll;
}
