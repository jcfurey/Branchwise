// What the page's host remembers about each repository for the page. The records are stored as
// JSON and cross the wire, so they hold plain data only.

/**
 * How the chosen branch shapes the graph. `"filter"` loads that branch's history only; `"focus"`
 * loads everything and brings out the branch's first-parent line; `"ancestors"` loads everything
 * and keeps every ancestor of the branch bright, merged ones included.
 */
export type BranchDisplay = "filter" | "focus" | "ancestors";

/** How far history outside the emphasis is faded. */
export type FocusDimming = "subtle" | "strong";

/** The view choices remembered with a repository and restored when it is selected again. */
export type GraphPreferences = {
  branchDisplay: BranchDisplay;
  /**
   * The branch to emphasise again, spelt as in the branch list (`remotes/<remote>/<branch>` for a
   * remote one), or `"*"` when the user chose every branch. Left out in filter mode; when left out,
   * or when the branch is gone, the checked-out branch is chosen instead.
   */
  focusBranch?: string;
  /** The emphasis is switched off, but its branch is kept. */
  focusPaused: boolean;
  focusDimming: FocusDimming;
  /** Whether remote-tracking branches appear in the graph at all. */
  showRemoteBranches: boolean;
};

/** The commit table's columns that can be hidden. The graph and the message always show. */
export type OptionalColumn = "date" | "author" | "commit";

/** What the extension remembers about one repository. A new record is `{ columnWidths: null }`. */
export type GitRepoState = {
  /**
   * Widths in CSS pixels of the graph, date, author and commit columns, in that order, or `null`
   * while the user has not resized the table. The description column takes what is left.
   */
  columnWidths: number[] | null;
  /**
   * Columns the user hid from the commit table, in table order. Their widths stay in
   * `columnWidths`, so a column shown again comes back as wide as it was. Left out until the user
   * first hides one.
   */
  hiddenColumns?: OptionalColumn[];
  /** Remotes whose branches the user hid, sorted and without repeats. Left out when there are none. */
  hiddenRemotes?: string[];
  /**
   * Globs naming branches to hide from the graph and the branch lists, one per entry, in the
   * order the user wrote them. Local branches are matched by name and remote-tracking ones by
   * their name after the remote. Left out until the user first sets some.
   */
  hiddenBranchPatterns?: string[];
  /** Left out until the page first saves them. */
  graphPreferences?: GraphPreferences;
  /** Local branches pinned to the top of the Branches pane, in the order pinned. */
  pinnedBranches?: string[];
  /** How the Branches pane orders local branches; by name until the user chooses. */
  branchSort?: BranchSort;
};

/** By name, or by the date of each branch's last commit, newest first. */
export type BranchSort = "name" | "recent";

/** The records of every repository, keyed by the repository's root path. */
export type GitRepoSet = { [repo: string]: GitRepoState };
