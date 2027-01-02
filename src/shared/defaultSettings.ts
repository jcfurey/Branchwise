import type { DateType } from "@/backend/types";
import type { WebviewConfig } from "@/types";

/** The colours package.json declares as the default of `branchwise.graphColours`. */
const GRAPH_COLOURS: readonly string[] = [
  "#0085d9",
  "#d9008f",
  "#00d90a",
  "#d98500",
  "#a300d9",
  "#ff0000",
  "#00d9cc",
  "#e138e8",
  "#85d900",
  "#dc5b23",
  "#6f24d6",
  "#ffcc00"
];

/**
 * The lane colours Branchwise contributes to colour themes, `branchwise.graphLane1` to
 * `branchwise.graphLane12`, as the CSS variables VS Code gives the page. Each falls back to the
 * setting's default colour for the lane, which is also its default in every theme, so the graph
 * looks the same until a theme or `workbench.colorCustomizations` changes one.
 */
export const THEME_GRAPH_COLOURS: readonly string[] = GRAPH_COLOURS.map(
  (colour, index) => `var(--vscode-branchwise-graphLane${index + 1}, ${colour})`
);

/** What the page displays with while the user has set nothing, as package.json declares it. */
export const DEFAULT_DISPLAY: Omit<WebviewConfig, "locale"> = {
  autoCenterCommitDetailsView: true,
  branchHoverPreview: true,
  commitHoverCards: true,
  commitDetailsPosition: "inline",
  conflictForecast: "localAndRemote",
  dateFormat: "Date & Time",
  dateSeparators: true,
  dragAndDrop: true,
  graphColours: THEME_GRAPH_COLOURS,
  graphStyle: "rounded",
  initialLoadCommits: 300,
  issueLinks: [],
  loadMoreCommits: 100,
  markAppliedCommits: true,
  overviewMarkers: true,
  rowDensity: "default",
  showChangesColumn: false,
  showCurrentBranchByDefault: false,
  showNearestBranch: true,
  showWorktrees: true,
  singleKeyShortcuts: true
};

/** The same for what only the host works with. */
export const DEFAULT_SETTINGS: {
  dateType: DateType;
  maxDepthOfRepoSearch: number;
  nestedRepoSearchDepth: number;
  showSignatures: boolean;
  showUncommittedChanges: boolean;
} = {
  dateType: "Author Date",
  maxDepthOfRepoSearch: 0,
  nestedRepoSearchDepth: 3,
  showSignatures: true,
  showUncommittedChanges: true
};
