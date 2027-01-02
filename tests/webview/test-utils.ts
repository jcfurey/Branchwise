import type { LocalizedStrings } from "@/strings/webview";
import type { WebviewConfig } from "@/types";
import { selectRepo } from "@/webview/lib/actions";
import { receiveNotification } from "@/webview/lib/notifications";
import { resetRepositoryState } from "@/webview/lib/repository-actions";
import { rpcClient } from "@/webview/lib/rpc-client";
import { selectedRepo } from "@/webview/lib/stores";
import { initializeWebviewConfig } from "@/webview/lib/webview-config";

import { latest, refuse } from "@tests/webview/protocol";

/**
 * The settings every page under test starts with. One object for the whole module graph, left
 * open to changes: some tests adjust a field of it in place through `getWebviewConfig()`.
 */
const settings: WebviewConfig = {
  autoCenterCommitDetailsView: true,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  dateFormat: "Date & Time",
  dateSeparators: true,
  dragAndDrop: true,
  graphColours: [],
  graphStyle: "rounded",
  initialLoadCommits: 300,
  issueLinks: [],
  loadMoreCommits: 100,
  markAppliedCommits: true,
  locale: "en",
  rowDensity: "default",
  overviewMarkers: true,
  showChangesColumn: false,
  showCurrentBranchByDefault: false,
  showNearestBranch: true,
  showWorktrees: true,
  singleKeyShortcuts: true
};

/** Strings that read as their own keys, so that a test can find a text by the name it has. */
const keyNames = new Proxy(
  {},
  {
    get: (_target, key) => String(key)
  }
) as LocalizedStrings;

/**
 * Prepare the page for a test: give it its settings and its strings, and start handling what its
 * host sends. The settings can be given only once per module graph, so a file calls this once, at
 * its top level or in `beforeAll`. `protocol.ts` has what a test needs to play the host.
 */
export function setupWebviewTest(): void {
  initializeWebviewConfig(settings);
  Object.defineProperty(window, "l10n", {
    value: keyNames,
    configurable: true,
    enumerable: false,
    writable: false
  });
  rpcClient.init(receiveNotification);
}

/**
 * Give up the graph's reads that an earlier test left unanswered, so that the page does not stop
 * them in the next. Call it before the stores are set and the record of messages is cleared.
 */
export function dropReads(): void {
  selectedRepo.value = undefined;
  // Choosing a repository stops the reads for the one before, and starts two of its own.
  selectRepo("/between-tests");
  selectedRepo.value = undefined;
  refuse(latest("git.branches"), "given up");
  resetRepositoryState();
}
