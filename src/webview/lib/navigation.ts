import { computed, signal } from "@preact/signals";

import type { HistoryEntry, HistoryFilter } from "@/backend/types";
import type { GraphPreferences, SidebarPane } from "@/types";
import { pageScrollTop, scrollPageTo } from "@/webview/lib/page-scroll";
import { rpcClient } from "@/webview/lib/rpc-client";
import {
  branchDisplay,
  focusDimming,
  focusPaused,
  repoStates,
  selectedBranch,
  selectedRepo,
  showRemoteBranch
} from "@/webview/lib/stores";
import { vscode } from "@/webview/lib/vscode";
import type { WorkspaceFilter, WorkspaceOrder } from "@/webview/lib/workspace-status";
import type { BranchDisplay, FocusDimming } from "@/webview/types";

export const emptyFilter = (): HistoryFilter => ({
  text: "",
  author: "",
  since: "",
  until: "",
  path: "",
  revision: "",
  follow: false,
  committer: "",
  branch: "",
  tag: "",
  changes: "",
  regex: false,
  lines: ""
});
type SavedFilter = { name: string; filter: HistoryFilter };
type SavedRepo = {
  filter: HistoryFilter;
  saved: SavedFilter[];
  scroll: number;
  branchDisplay?: BranchDisplay;
  focusBranch?: string | undefined;
  focusPaused?: boolean;
  focusDimming?: FocusDimming;
};
type NavigationState = {
  repos: Record<string, SavedRepo>;
  /** The repository shown, which a page loaded again goes back to. */
  selected?: string;
  workspace: boolean;
  /** The branches pane is open. Absent in state saved before the pane existed. */
  refs?: boolean;
  /** Sections of the branches pane the user collapsed. */
  collapsed?: string[];
  /** The search row is open. It also opens while a filter is active. */
  search?: boolean;
  /** The view shown below the header. Absent in state saved before the tabs existed. */
  tab?: ViewTab;
  /** The total the Workspace tree is narrowed to, and how it orders repositories. */
  workspaceFilter?: WorkspaceFilter | null;
  workspaceOrder?: WorkspaceOrder;
};
/** The views the header switches between. */
export type ViewTab = "graph" | "reflog" | "statistics";
const initial = vscode.getState() as { navigation?: NavigationState } | null;
let saved: NavigationState = initial?.navigation ?? { repos: {}, workspace: false };
export const historyFilter = signal<HistoryFilter>(emptyFilter());
export const savedFilters = signal<SavedFilter[]>([]);
export const historyOffset = signal(0);
export const historyActive = computed(() =>
  Object.values(historyFilter.value).some((value) => typeof value === "string" && value !== "")
);
export const selectedCommits = signal<HistoryEntry[]>([]);
/** The same by hash, so that each of thousands of rows can tell at once whether it is selected. */
export const selectedHashes = computed<ReadonlySet<string>>(
  () => new Set(selectedCommits.value.map((commit) => commit.hash))
);
export const workspaceVisible = signal(saved.workspace);
export const refsVisible = signal(saved.refs ?? true);
export const collapsedSections = signal<ReadonlySet<string>>(new Set(saved.collapsed ?? []));
export const searchVisible = signal(saved.search ?? false);
export const activeTab = signal<ViewTab>(saved.tab ?? "graph");
export const workspaceFilter = signal<WorkspaceFilter | null>(saved.workspaceFilter ?? null);
export const workspaceOrder = signal<WorkspaceOrder>(saved.workspaceOrder ?? "name");
export const focusedCommit = signal<string | null>(null);
/**
 * A commit to scroll to, focus and select once the rows on screen include it, or `null`. The
 * graph table takes it; a new search or repository drops it.
 */
export const pendingReveal = signal<string | null>(null);
/** Whether the table also opens the details of `pendingReveal` once it selects the row. */
export const revealDetails = signal(false);
export const restoreScroll = signal<number | null>(null);
let selectionRows: HistoryEntry[] = [];
let selectionAnchor: string | null = null;

export function selectionInGraphOrder() {
  const selected = new Set(selectedCommits.value.map((entry) => entry.hash));
  return [
    ...selectionRows.filter((entry) => selected.has(entry.hash)),
    ...selectedCommits.value.filter(
      (entry) => !selectionRows.some((row) => row.hash === entry.hash)
    )
  ];
}

function persist() {
  const current = vscode.getState();
  vscode.setState({
    ...(typeof current === "object" && current !== null ? current : {}),
    navigation: saved
  });
}

export function leaveNavigation(repo: string | undefined) {
  if (repo === undefined) {
    return;
  }
  saved.repos[repo] = {
    filter: historyFilter.value,
    saved: savedFilters.value,
    branchDisplay: branchDisplay.value,
    focusBranch:
      branchDisplay.value === "filter"
        ? undefined
        : (selectedBranch.value ?? savedFocusBranch(repo)),
    focusPaused: focusPaused.value,
    focusDimming: focusDimming.value,
    // While a position waits for its rows, or another tab shows, the window is not where the
    // graph was left.
    scroll:
      restoreScroll.value ||
      (activeTab.value === "graph" ? pageScrollTop() : (saved.repos[repo]?.scroll ?? 0))
  };
  persist();
  // Initial branch loading has not resolved the saved target yet. Do not replace it
  // with defaults if a scroll event or quick repository switch occurs meanwhile.
  if (selectedBranch.value === undefined) {
    return;
  }
  const graphPreferences: GraphPreferences = {
    branchDisplay: branchDisplay.value,
    ...(branchDisplay.value !== "filter" ? { focusBranch: selectedBranch.value } : {}),
    focusPaused: focusPaused.value,
    focusDimming: focusDimming.value,
    showRemoteBranches: showRemoteBranch.value
  };
  const state = repoStates.value[repo];
  if (JSON.stringify(state?.graphPreferences) === JSON.stringify(graphPreferences)) {
    return;
  }
  repoStates.value = {
    ...repoStates.value,
    [repo]: { columnWidths: null, ...state, graphPreferences }
  };
  rpcClient.call("repo.save", { repo, state: { graphPreferences } });
}

export function restoreGraphPreferences(repo: string) {
  // Accept old webview state until this repository has durable preferences.
  const state = repoStates.value[repo]?.graphPreferences ?? saved.repos[repo];
  branchDisplay.value = state?.branchDisplay ?? "filter";
  focusPaused.value = state?.focusPaused ?? false;
  focusDimming.value = state?.focusDimming ?? "subtle";
  showRemoteBranch.value = repoStates.value[repo]?.graphPreferences?.showRemoteBranches ?? true;
}

export function enterNavigation(repo: string) {
  const state = saved.repos[repo];
  restoreGraphPreferences(repo);
  historyFilter.value = { ...emptyFilter(), ...state?.filter };
  savedFilters.value = state?.saved ?? [];
  historyOffset.value = 0;
  selectedCommits.value = [];
  focusedCommit.value = null;
  pendingReveal.value = null;
  revealDetails.value = false;
  restoreScroll.value = state?.scroll ?? 0;
  saved.selected = repo;
  persist();
}

/** The repository shown last, even by a page that VS Code has since loaded again. */
export function savedRepo(): string | undefined {
  return saved.selected;
}

export function savedFocusBranch(repo: string) {
  const preferences = repoStates.value[repo]?.graphPreferences;
  return preferences === undefined ? saved.repos[repo]?.focusBranch : preferences.focusBranch;
}

/** Show a view below the header, and remember it for the next time the panel opens. */
export function showTab(tab: ViewTab) {
  const from = activeTab.value;
  if (from === tab) {
    return;
  }
  const repo = selectedRepo.value;
  // The window's scroll position is the graph's: the other views are short pages of their own.
  // Keep it on the way out, while the graph is still on screen, and go back to it on the way in.
  if (from === "graph" && restoreScroll.value === null) {
    leaveNavigation(repo);
  }
  activeTab.value = tab;
  saved.tab = tab;
  persist();
  if (tab === "graph" && repo !== undefined) {
    restoreScroll.value = saved.repos[repo]?.scroll ?? 0;
  }
}

export function setHistoryFilter(filter: HistoryFilter) {
  // The filter and its results belong to the graph.
  showTab("graph");
  // A filter saved before a field existed lacks it.
  historyFilter.value = { ...emptyFilter(), ...filter };
  historyOffset.value = 0;
  selectedCommits.value = [];
  focusedCommit.value = null;
  pendingReveal.value = null;
  revealDetails.value = false;
  leaveNavigation(selectedRepo.value);
}

export function focusHistory(hash: string) {
  const filter = { ...emptyFilter(), revision: hash };
  // Asking again for what is shown brings no new rows, which is when a pending scroll is done.
  const shown =
    historyOffset.value === 0 && JSON.stringify(historyFilter.value) === JSON.stringify(filter);
  setHistoryFilter(filter);
  focusedCommit.value = hash;
  if (!shown || restoreScroll.value !== null) {
    // The position the graph's tab would go back to gives way too.
    restoreScroll.value = 0;
  } else {
    scrollPageTo(0);
  }
}

export function saveHistoryFilter(name: string) {
  if (!name.trim()) {
    return;
  }
  savedFilters.value = [
    ...savedFilters.value.filter((item) => item.name !== name.trim()),
    { name: name.trim(), filter: { ...historyFilter.value } }
  ];
  leaveNavigation(selectedRepo.value);
}

export function deleteHistoryFilter(name: string) {
  savedFilters.value = savedFilters.value.filter((item) => item.name !== name);
  leaveNavigation(selectedRepo.value);
}

export function toggleWorkspace() {
  workspaceVisible.value = !workspaceVisible.value;
  saved.workspace = workspaceVisible.value;
  persist();
}

/** Narrow the Workspace tree to one total of its overview, or show every repository again. */
export function setWorkspaceFilter(filter: WorkspaceFilter | null) {
  workspaceFilter.value = filter;
  saved.workspaceFilter = filter;
  persist();
}

export function setWorkspaceOrder(order: WorkspaceOrder) {
  workspaceOrder.value = order;
  saved.workspaceOrder = order;
  persist();
}

export function toggleRefs() {
  refsVisible.value = !refsVisible.value;
  saved.refs = refsVisible.value;
  persist();
}

export function showPane(pane: SidebarPane) {
  const visible = pane === "refs" ? refsVisible : workspaceVisible;
  if (visible.value) {
    return;
  }
  visible.value = true;
  if (pane === "refs") {
    saved.refs = true;
  } else {
    saved.workspace = true;
  }
  persist();
}

export function toggleSearch() {
  searchVisible.value = !searchVisible.value;
  saved.search = searchVisible.value;
  persist();
}

export function showSearch() {
  showTab("graph");
  if (searchVisible.value) {
    return;
  }
  searchVisible.value = true;
  saved.search = true;
  persist();
}

export function toggleSection(id: string) {
  const next = new Set(collapsedSections.value);
  if (!next.delete(id)) {
    next.add(id);
  }
  collapsedSections.value = next;
  saved.collapsed = [...next];
  persist();
}

export function selectCommitRows(
  commit: HistoryEntry,
  rows: HistoryEntry[],
  toggle: boolean,
  range: boolean
) {
  selectionRows = rows;
  if (selectedCommits.value.length === 0) {
    selectionAnchor = null;
  }
  if (range && selectionAnchor) {
    const a = rows.findIndex((row) => row.hash === selectionAnchor);
    const b = rows.findIndex((row) => row.hash === commit.hash);
    if (a >= 0 && b >= 0) {
      selectedCommits.value = rows
        .slice(Math.min(a, b), Math.max(a, b) + 1)
        .filter((row) => row.hash !== "*");
      return;
    }
  }
  selectionAnchor = commit.hash;
  if (toggle) {
    selectedCommits.value = selectedCommits.value.some((row) => row.hash === commit.hash)
      ? selectedCommits.value.filter((row) => row.hash !== commit.hash)
      : [...selectedCommits.value, commit];
  } else {
    selectedCommits.value = [commit];
  }
}
