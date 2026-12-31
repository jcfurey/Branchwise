import { existsSync } from "node:fs";

import * as vscode from "vscode";

import type { ConflictForecastScope, DateType } from "@/backend/types";
import { readIssueLinks } from "@/extension/issue-links";
import type { CommitDetailsPosition, DateFormat, GraphStyle, RowDensity } from "@/types";

type TabIconColourTheme = "colour" | "grey";

/** The colours package.json declares as the default of `branchwise.graphColours`. */
const DEFAULT_GRAPH_COLOURS: readonly string[] = [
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
 * The item `pattern` of `branchwise.graphColours` in package.json. Using the same rule means the
 * graph drops exactly the entries the Settings editor warns about.
 */
const GRAPH_COLOUR =
  /^\s*(#[0-9a-fA-F]{6}|#[0-9a-fA-F]{8}|rgba?\s*\(\d{1,3},\s*\d{1,3},\s*\d{1,3}\))\s*$/;

/** No count or depth setting goes above this, so an absurd value never reaches Git. */
const WHOLE_NUMBER_CEILING = 1_000_000;

/** The executable the built-in Git extension runs, once `resolveBuiltInGitPath` found it. */
let builtInGitPath: string | undefined;

/** Git extension exports, as far as this module reads them. */
type BuiltInGit = {
  getAPI(version: 1): { git?: { path?: unknown } } | undefined;
};

/** Which executable the built-in Git extension found, or undefined when it cannot say. */
async function askGitExtension(): Promise<string | undefined> {
  try {
    const extension = vscode.extensions.getExtension<BuiltInGit | undefined>("vscode.git");
    if (extension === undefined) {
      return undefined;
    }
    const api = extension.isActive ? extension.exports : await extension.activate();
    // getAPI throws when the user disabled the extension with `git.enabled: false`.
    const found = api?.getAPI(1)?.git?.path;
    return typeof found === "string" && found !== "" ? found : undefined;
  } catch {
    return undefined;
  }
}

/** The lookup under way, if any. Until it ends, `gitPath` may name a Git that is not there. */
let gitPathLookup: Promise<void> | undefined;

/**
 * Ask the built-in Git extension which executable it found, so the graph runs the same Git as
 * Source Control. Any failure leaves `gitPath` to the `git.path` setting. Never rejects: activation
 * starts this without waiting for it.
 */
export function resolveBuiltInGitPath(): Promise<void> {
  const lookup = askGitExtension().then((found) => {
    builtInGitPath = found;
    gitPathLookup = undefined;
  });
  gitPathLookup = lookup;
  return lookup;
}

/**
 * Settles once `gitPath` is certain; undefined when it is already. Only what VS Code asks for
 * while a window opens can come before that, such as the documents of a restored diff.
 */
export const gitPathSettled = (): Promise<void> | undefined => gitPathLookup;

/**
 * The executable named by VS Code's `git.path` setting, which holds one path or a list of them.
 * The first candidate found on disk wins, then the first candidate at all, and without any the
 * operating system looks `git` up on the PATH.
 */
export function configuredGitPath(value: unknown): string {
  const candidates = (Array.isArray(value) ? value : [value]).filter(
    (candidate): candidate is string => typeof candidate === "string" && candidate.trim() !== ""
  );
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0] ?? "git";
}

/**
 * A count or depth setting as an integer from `minimum` to one million. A value that is not a
 * finite number yields `fallback`, which is returned as it is.
 */
export function wholeNumber(value: unknown, minimum: number, fallback: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  // Math.max also turns -0 into 0.
  return Math.min(Math.max(Math.floor(value), minimum), WHOLE_NUMBER_CEILING);
}

/** A Branchwise setting, read afresh on every call so changes apply at once. */
function setting<T>(key: string, fallback: T): T {
  return vscode.workspace.getConfiguration("branchwise").get<T>(key, fallback);
}

function wholeNumberSetting(key: string, minimum: number, fallback: number): number {
  return wholeNumber(setting<unknown>(key, fallback), minimum, fallback);
}

/**
 * The lane colours Branchwise contributes to colour themes, `branchwise.graphLane1` to
 * `branchwise.graphLane12`, as the CSS variables VS Code gives the page. Each falls back to the
 * setting's default colour for the lane, which is also its default in every theme, so the graph
 * looks the same until a theme or `workbench.colorCustomizations` changes one.
 */
const THEME_GRAPH_COLOURS: readonly string[] = DEFAULT_GRAPH_COLOURS.map(
  (colour, index) => `var(--vscode-branchwise-graphLane${index + 1}, ${colour})`
);

/** Whether the user set `branchwise.graphColours` anywhere, rather than leaving the default. */
function graphColoursSet(): boolean {
  const scopes = vscode.workspace.getConfiguration("branchwise").inspect("graphColours");
  return (
    scopes?.globalValue !== undefined ||
    scopes?.workspaceValue !== undefined ||
    scopes?.workspaceFolderValue !== undefined
  );
}

/**
 * The entries of the colour list that the graph can draw, in their order and as written. Without
 * a usable list from the user, the theme's lane colours.
 */
function graphColours(): string[] {
  const stored: unknown = graphColoursSet()
    ? setting<unknown>("graphColours", undefined)
    : undefined;
  // A list is required; anything else counts as no setting at all.
  if (!Array.isArray(stored)) {
    return [...THEME_GRAPH_COLOURS];
  }
  // The test reads each entry's string form, so a non-string entry that reads as a colour (such
  // as ["#000000"]) is kept as it is.
  return (stored as readonly unknown[]).filter((colour) =>
    GRAPH_COLOUR.test(String(colour))
  ) as string[];
}

/**
 * Branchwise settings as the rest of the extension reads them. The defaults match package.json.
 * Members never use `this`, so callers may pass them around on their own.
 */
export const extConfig = {
  autoCenterCommitDetailsView: () => setting<boolean>("autoCenterCommitDetailsView", true),
  branchHoverPreview: () => setting<boolean>("branchHoverPreview", true),
  commitHoverCards: () => setting<boolean>("commitHoverCards", true),
  commitDetailsPosition: () => setting<CommitDetailsPosition>("commitDetailsPosition", "inline"),
  conflictForecast: () => setting<ConflictForecastScope>("conflictForecast", "localAndRemote"),
  dateFormat: () => setting<DateFormat>("dateFormat", "Date & Time"),
  dateSeparators: () => setting<boolean>("dateSeparators", true),
  dateType: () => setting<DateType>("dateType", "Author Date"),
  dragAndDrop: () => setting<boolean>("dragAndDrop", true),
  /** The built-in Git extension's executable when known, otherwise the `git.path` setting. */
  gitPath: (): string =>
    builtInGitPath ?? configuredGitPath(vscode.workspace.getConfiguration("git").get("path")),
  graphColours,
  graphStyle: () => setting<GraphStyle>("graphStyle", "rounded"),
  initialLoadCommits: () => wholeNumberSetting("initialLoadCommits", 1, 300),
  /** The valid entries of `branchwise.issueLinks`; the others are reported in the log. */
  issueLinks: () => readIssueLinks(setting<unknown>("issueLinks", [])),
  loadMoreCommits: () => wholeNumberSetting("loadMoreCommits", 1, 100),
  markAppliedCommits: () => setting<boolean>("markAppliedCommits", true),
  maxDepthOfRepoSearch: () => wholeNumberSetting("maxDepthOfRepoSearch", 0, 0),
  nestedRepoSearchDepth: () => wholeNumberSetting("nestedRepoSearchDepth", 0, 3),
  rowDensity: () => setting<RowDensity>("rowDensity", "default"),
  overviewMarkers: () => setting<boolean>("overviewMarkers", true),
  showChangesColumn: () => setting<boolean>("showChangesColumn", false),
  showCurrentBranchByDefault: () => setting<boolean>("showCurrentBranchByDefault", false),
  showNearestBranch: () => setting<boolean>("showNearestBranch", true),
  showSignatures: () => setting<boolean>("showSignatures", true),
  showUncommittedChanges: () => setting<boolean>("showUncommittedChanges", true),
  showWorktrees: () => setting<boolean>("showWorktrees", true),
  singleKeyShortcuts: () => setting<boolean>("singleKeyShortcuts", true),
  tabIconColourTheme: () => setting<TabIconColourTheme>("tabIconColourTheme", "colour")
};

export type Config = typeof extConfig;
