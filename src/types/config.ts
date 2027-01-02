import type { ConflictForecastScope } from "@/backend/types";

/**
 * Values of the `branchwise.dateFormat` setting. The extension passes a hand-edited value on
 * unchecked, so readers show anything they do not recognise as `"Date & Time"`.
 */
export type DateFormat = "Date & Time" | "Date Only" | "Relative";

/**
 * Values of the `branchwise.commitDetailsPosition` setting: under the commit's row, or in a pane
 * docked below or to the right of the graph. Readers open anything else under the row.
 */
export type CommitDetailsPosition = "inline" | "bottom" | "right";

/** Values of the `branchwise.graphStyle` setting. Readers draw curves for anything but angular. */
export type GraphStyle = "rounded" | "angular";

/**
 * Values of the `branchwise.rowDensity` setting, which sets how tall the commit rows are. Readers
 * use the default height for anything they do not recognise.
 */
export type RowDensity = "compact" | "default" | "comfortable";

/**
 * An entry of `branchwise.issueLinks` that the extension accepted: a regular expression of at
 * most 200 characters that compiles and cannot match empty text, and an `http:` or `https:`
 * address in which `$0` stands for the whole match and `$1` to `$9` for its groups.
 */
export type IssueLink = Readonly<{ pattern: string; url: string }>;

/**
 * What the page's host can do for it. The page leaves out what the host cannot, and a host refuses
 * what it did not offer all the same.
 */
export type HostFeatures = Readonly<{
  /** Run actions that change a repository. Without them, the page only shows it. */
  actions: boolean;
  /**
   * Open what belongs to VS Code: its Source Control view and settings, the walkthrough and the
   * guide, and the Go to picker.
   */
  editorViews: boolean;
}>;

/**
 * The display settings the page works from. The extension builds a fresh object from the
 * `branchwise.*` settings and the display language, sends it in `webview.initialize`, and sends the
 * whole of it again in `config.changed`; the page replaces its copy rather than editing it.
 */
export type WebviewConfig = Readonly<{
  /** Centre the opened commit details in the window, rather than scroll only as far as needed. */
  autoCenterCommitDetailsView: boolean;
  /** Show a branch or tag label's history lightly while the pointer rests on it. */
  branchHoverPreview: boolean;
  /** Show a card about a commit when the pointer or the keyboard rests on its row. */
  commitHoverCards: boolean;
  /** Where a commit's details open. */
  commitDetailsPosition: CommitDetailsPosition;
  /**
   * Which branches the conflict forecast tries. The page reads anything but `local` and `off` as
   * `localAndRemote`, the default.
   */
  conflictForecast: ConflictForecastScope;
  dateFormat: DateFormat;
  /** Mark where each day's commits begin, and name the day of the topmost row while scrolled. */
  dateSeparators: boolean;
  /** Let commits and branches be dragged onto branch labels to start an action. */
  dragAndDrop: boolean;
  /**
   * The branch palette, in the order the graph hands colours out. Entries are kept exactly as
   * written in the setting, and the list may be empty. While the user has not set it, the entries
   * are CSS `var()` references to the theme colours `branchwise.graphLane1` and on.
   */
  graphColours: readonly string[];
  graphStyle: GraphStyle;
  /** Rows asked for when a branch is first shown: a whole number from 1 to 1 000 000. */
  initialLoadCommits: number;
  /** Custom issue links for commit messages, the valid entries only, in the setting's order. */
  issueLinks: readonly IssueLink[];
  /** Rows added by each "load more", with the same bounds. */
  loadMoreCommits: number;
  /**
   * Mark the commits of a focused or shown branch whose change the checked-out branch already
   * has, as after a cherry-pick or a rebase.
   */
  markAppliedCommits: boolean;
  /** Show the strip of marks for HEAD, refs and the selection beside the table. */
  overviewMarkers: boolean;
  /** VS Code's display language (`en`, `fr`, `zh-cn`, ...), used for every `Intl` format. */
  locale: string;
  rowDensity: RowDensity;
  /** Add the Changes column, with the lines each commit added and deleted, to the graph. */
  showChangesColumn: boolean;
  /** In filter mode, open a repository on its checked-out branch rather than on every branch. */
  showCurrentBranchByDefault: boolean;
  /** After a commit without a branch label of its own, name the nearest branch containing it. */
  showNearestBranch: boolean;
  /**
   * Mark the commits other worktrees have checked out, with a dot for those with uncommitted
   * changes, which the page then asks the extension to check.
   */
  showWorktrees: boolean;
  /** Let single keys, such as `b` for Create Branch, act on the focused commit row. */
  singleKeyShortcuts: boolean;
}>;
