import { computed } from "@preact/signals";
import type { TargetedKeyboardEvent } from "preact";
import { useMemo } from "preact/hooks";

import type { ConflictForecastEntry, GitRef, HistoryEntry, SubjectedCommit } from "@/backend/types";
import { abbrevCommit } from "@/shared/string";
import { ChangesCell } from "@/webview/components/commit/ChangeCounts";
import { RefLabel } from "@/webview/components/commit/RefLabel";
import { SignedMark } from "@/webview/components/commit/SignatureBadge";
import { WorktreeLabel } from "@/webview/components/commit/WorktreeMarker";
import { fileContextMenu, lineChangesEntry } from "@/webview/components/history/file-menu";
import { KebabIcon } from "@/webview/components/ui/Icons";
import { OPTIONAL_COLUMNS, UNCOMMITTED_CHANGES } from "@/webview/constants";
import { type Dimming, focusColour } from "@/webview/graph/focus";
import type { BranchRelation } from "@/webview/graph/types";
import { closeCommitDetails } from "@/webview/lib/actions";
import { appliedTitle } from "@/webview/lib/applied-commits";
import { runRowShortcut } from "@/webview/lib/commit-shortcuts";
import { conflictForRef } from "@/webview/lib/conflict-forecast";
import { openContextMenu } from "@/webview/lib/dialogs";
import { dragAndDropOn } from "@/webview/lib/drag-drop";
import { offered } from "@/webview/lib/host-features";
import { revealCommit } from "@/webview/lib/jump-to-head";
import {
  commitMenu,
  commitMenuSource,
  type CommitMessages,
  refMenu,
  refMenuSource
} from "@/webview/lib/menus";
import {
  focusedCommit,
  historyFilter,
  selectCommitRows,
  selectedCommits,
  selectedHashes
} from "@/webview/lib/navigation";
import { pageScrollTop, pageViewport, scrollPageTo } from "@/webview/lib/page-scroll";
import { activeSource, contextMenu, shownColumns, uncommittedChanges } from "@/webview/lib/stores";
import { rowHeight } from "@/webview/lib/webview-config";
import { type WorktreeMarker, worktreeMarkers } from "@/webview/lib/worktrees";
import { getCommitDate, getRelativeDate } from "@/webview/utils/date";
import { format } from "@/webview/utils/format";
import { initials } from "@/webview/utils/initials";
import { commitRowLabel } from "@/webview/utils/rowDescription";

/** A commit that no remote-tracking branch has yet, or that no local branch has yet. */
export type PushState = "unpushed" | "unpulled";

/** What a row needs to know of the whole table, when the user does something with it. */
export type TableRows = {
  /** Every row in display order, for arrow keys and range selection. */
  rows: Array<HistoryEntry>;
  messages: CommitMessages;
};

type CommitRowProps = {
  commit: HistoryEntry;
  /**
   * The table's rows as they are now. Read by the row's handlers and never while it renders: the
   * same object holds every later list, so a row is not told when only other rows changed.
   */
  table: { readonly current: TableRows };
  /** Whether Tab enters the table at this row. The table has exactly one such row. */
  tabStop?: boolean;
  isHead: boolean;
  headBranch: string | null;
  /** Colour of the row's lane, or `undefined` when no palette is configured. */
  colour: string | undefined;
  relation?: BranchRelation;
  keepMergedBright?: boolean;
  /** How strongly the graph dims history away from the focused branch; the labels follow it. */
  dimming?: Dimming;
  /** The ref whose preview holds this commit, as the branch list spells it, if one is shown. */
  previewBranch?: string | undefined;
  /** The nearest branch containing the commit, for a row without a branch label of its own. */
  nearestBranch?: string | undefined;
  /** Whether the row above already names that branch, so that this row need not repeat it. */
  nearestAbove?: boolean | undefined;
  /** Whether only this computer, or only a remote, has the commit; undefined for neither. */
  push?: PushState | undefined;
  /**
   * The forecast of each branch that would conflict if merged into HEAD, by branch name, a
   * remote one as `remotes/<remote>/<branch>`.
   */
  conflicts?: ReadonlyMap<string, ConflictForecastEntry> | undefined;
  /**
   * Set when the checked-out branch already has this commit's change: its commit with the same
   * change, or `null` when that is not known.
   */
  applied?: SubjectedCommit | null | undefined;
  /** Whether the details of this row are open beneath it. */
  expanded: boolean;
  /** Whether this commit is the first of its day, below a commit from another day. */
  dayStart?: boolean;
  /** Called with the row's hash, so that one function can serve every row. */
  onSelect: ((hash: string) => void) | undefined;
  /** Asks the table to scroll the graph sideways until this commit's dot shows. */
  onRevealLane?: (hash: string) => void;
  /** Whether the row ends with a cell of the Changes column. */
  showChanges?: boolean;
  /**
   * Whether a card about the commit shows when the pointer rests on its message. The message then
   * has no tooltip of its own, which would cover the card.
   */
  hoverCards?: boolean;
};

/** Where a keyboard-opened menu hangs, from the row's left edge, in pixels. */
const MENU_INSET = 80;

/**
 * Keys that move to another row, and where each one lands from row `at`, clamped to the rows
 * there are. A row missing from the list counts as sitting just above the first. `page` is how
 * many rows the Page keys move by.
 */
type Move = (at: number, last: number, page: number) => number;
const MOVES = new Map<string, Move>([
  ["ArrowUp", (at) => Math.max(at - 1, 0)],
  ["ArrowDown", (at, last) => Math.min(at + 1, last)],
  ["PageUp", (at, _last, page) => Math.max(at - page, 0)],
  ["PageDown", (at, last, page) => Math.min(at + page, last)],
  ["Home", () => 0],
  ["End", (_at, last) => last]
]);

/**
 * How many rows a Page key moves by from `row`: as many as show at once under the table's
 * heading, less one, so that the last row of one screen is the first of the next.
 */
function pageOf(row: HTMLTableRowElement): number {
  const { top, bottom } = pageViewport();
  const heading = row.closest("table")?.querySelector("thead")?.offsetHeight ?? 0;
  // By the height every row is given, not this row's own, which a label can make a pixel
  // taller: the same key then moves as far from any row.
  const fit = Math.floor((bottom - top - heading) / rowHeight());
  return Math.max(1, fit - 1);
}

/** Labels in the order they arrive, except that the checked-out branch leads. */
function orderRefs(refs: Array<GitRef>, headBranch: string | null) {
  const current = refs.findIndex((ref) => ref.type === "head" && ref.name === headBranch);
  return current <= 0 ? refs : [refs[current]!, ...refs.filter((_ref, index) => index !== current)];
}

/** One label on a row: a ref, and the remote branches of the same name that it stands for. */
export type ShownRef = { ref: GitRef; remotes: Array<GitRef> };

/**
 * The labels of a row in `orderRefs` order. A remote branch named like a local branch on the
 * same commit, such as `origin/main` beside `main`, joins that branch's label instead of taking
 * one of its own. So does a remote's `HEAD`, such as `origin/HEAD`, which only names the
 * remote's default branch: it joins the first branch label on the commit, if there is one.
 */
export function shownRefs(refs: Array<GitRef>, headBranch: string | null): Array<ShownRef> {
  if (refs.length === 0) {
    return [];
  }
  const ordered = orderRefs(refs, headBranch);
  // A remote can precede its local branch. Give each local a list first, then fill the lists
  // in display order without searching all the refs again for each branch at a busy tip.
  const locals = new Map<string, Array<GitRef>>();
  for (const ref of ordered) {
    if (ref.type === "head") {
      locals.set(ref.name, []);
    }
  }
  const shown: Array<ShownRef> = [];
  const heads: Array<GitRef> = [];
  for (const ref of ordered) {
    if (remoteHead(ref)) {
      heads.push(ref);
      continue;
    }
    const joined = ref.type === "remote" ? locals.get(remoteBranchName(ref)) : undefined;
    if (joined !== undefined) {
      joined.push(ref);
    } else {
      shown.push({ ref, remotes: ref.type === "head" ? locals.get(ref.name)! : [] });
    }
  }
  const host = shown.find((item) => item.ref.type !== "tag");
  for (const ref of heads) {
    if (host === undefined) {
      shown.push({ ref, remotes: [] });
    } else {
      host.remotes.push(ref);
    }
  }
  return shown;
}

/** Whether `ref` is a remote's `HEAD`, such as `origin/HEAD`. */
function remoteHead(ref: GitRef) {
  return ref.type === "remote" && ref.name.endsWith("/HEAD");
}

/** `origin/feature/x` without its remote: `feature/x`. */
function remoteBranchName(ref: GitRef) {
  return ref.name.slice(ref.name.indexOf("/") + 1);
}

/** Labels shown in full on a row before the rest fold into a "+N" button. */
const LABELS_SHOWN = 2;

/**
 * The worktrees on a row whose branch has no label of its own there to carry their mark: one on
 * a detached HEAD, or one whose branch label is folded into "+N".
 */
export function worktreesWithoutLabel(
  markers: ReadonlyArray<WorktreeMarker> | undefined,
  visible: ReadonlyArray<ShownRef>
): Array<WorktreeMarker> {
  const branches = new Set(visible.flatMap(({ ref }) => (ref.type === "head" ? [ref.name] : [])));
  return (markers ?? []).filter((marker) => !branches.has(marker.branch));
}

/**
 * The labels that do not fit on a row, as a "+N" button. Its tooltip lists them, and it opens a
 * menu of them; choosing one opens that ref's own menu in the same place.
 */
export function MoreRefs({
  hidden,
  headBranch
}: {
  hidden: Array<ShownRef>;
  headBranch: string | null;
}) {
  const refs = hidden.flatMap((item) => [item.ref, ...item.remotes]);
  const names = refs.map((ref) => ref.name);
  return (
    <button
      type="button"
      tabIndex={-1}
      data-more-refs={hidden.length}
      class="mt-0.5 mr-1.25 box-content inline-flex h-ref-label shrink-0 cursor-pointer items-center rounded-md border border-line bg-btn px-1.25 align-top text-xs hover:bg-btn-hover"
      title={names.join("\n")}
      aria-label={window.l10n.moreRefs.replace("{0}", () => names.join(", "))}
      onClick={(event) => {
        openContextMenu(
          event,
          `refs:${refs[0]?.hash ?? ""}`,
          refs.map((ref) => ({
            title: ref.name,
            looks: true,
            onClick: () => {
              const at = { x: event.clientX, y: event.clientY };
              const active = ref.type === "head" && ref.name === headBranch;
              contextMenu.value = {
                ...at,
                entries: offered(refMenu(ref, active)),
                source: refMenuSource(ref)
              };
            }
          }))
        );
      }}
    >
      +{hidden.length}
    </button>
  );
}

/** The text of the uncommitted-changes row for `count` changed paths, singular for one. */
function uncommittedText(count: number) {
  const l10n = window.l10n;
  return format(count === 1 ? l10n.uncommittedChange : l10n.uncommittedChanges, count).join("");
}

/** The value of `read`, watched so that a row re-renders only when that value changes. */
function useWatch<T extends boolean | string>(read: () => T, key: string) {
  return useMemo(() => computed(read), [key]).value;
}

/**
 * A small dot before the description: filled for a commit not pushed yet, a ring for one on a
 * remote that is not pulled yet. Its name says which, so the colour is never the only sign.
 */
export function PushDot({ state }: { state: PushState }) {
  const label = state === "unpushed" ? window.l10n.commitUnpushed : window.l10n.commitUnpulled;
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-push={state}
      class={`mr-1.25 size-2 shrink-0 rounded-full ${
        state === "unpushed" ? "bg-git-modified" : "border-[1.5px] border-git-added"
      }`}
    />
  );
}

/**
 * A muted "applied" after the description of a commit whose change the checked-out branch already
 * has. It is a word rather than a colour, and its tooltip names the commit with the same change,
 * which a click selects as the containing-refs chips select theirs.
 */
export function AppliedMark({ equivalent }: { equivalent: SubjectedCommit | null }) {
  const title = appliedTitle(equivalent);
  const look =
    "ml-1 h-4 shrink-0 rounded-sm border border-line-soft px-1 text-xs leading-3.5 text-muted";
  if (equivalent === null) {
    return (
      <span data-applied-as="" title={title} aria-label={title} class={look}>
        {window.l10n.appliedMark}
      </span>
    );
  }
  return (
    <button
      type="button"
      tabIndex={-1}
      data-applied-as={equivalent.hash}
      title={title}
      aria-label={title}
      class={`${look} cursor-pointer hover:bg-btn-hover`}
      onClick={(event) => {
        // The row would select itself otherwise.
        event.stopPropagation();
        revealCommit(equivalent.hash);
      }}
    >
      {window.l10n.appliedMark}
    </button>
  );
}

/**
 * Every cell is one line as tall as the table's rows, which is the grid the graph is drawn on. The
 * table sets `--row-height` from the `rowDensity` setting.
 */
const LINE = "h-(--row-height) truncate leading-(--row-height)";
const CELL = `${LINE} px-1`;

/**
 * One commit of the history table: its graph cell, description, date, author and short hash.
 * The row is also a keyboard stop: arrows move between rows, Enter opens the details, Space
 * toggles the selection, and the menu key opens the commit's actions. Other single keys run the
 * actions of `lib/shortcuts`.
 */
export function CommitRow({
  commit,
  table,
  tabStop = true,
  isHead,
  headBranch,
  colour,
  relation = "normal",
  keepMergedBright = false,
  dimming = "subtle",
  previewBranch,
  nearestBranch,
  nearestAbove = false,
  push,
  conflicts,
  applied,
  expanded,
  dayStart = false,
  onSelect,
  onRevealLane,
  showChanges = false,
  hoverCards = false
}: CommitRowProps) {
  const { hash } = commit;
  const uncommitted = hash === UNCOMMITTED_CHANGES;
  const source = commitMenuSource(hash);
  const menuOpen = useWatch(() => activeSource.value === source, source);
  const selected = useWatch(() => selectedHashes.value.has(hash), hash);
  // Every row shows its age, at least in its summary. It is drawn again once the words change, not
  // each time the clock turns.
  const age = useWatch(
    () => (uncommitted ? "" : getRelativeDate(commit.date)),
    `${hash} ${commit.date}`
  );
  const shown = shownColumns.value;
  const l10n = window.l10n;

  const message = uncommitted ? uncommittedText(uncommittedChanges.value) : commit.message;
  const labels = shownRefs(commit.refs, headBranch);
  const visible = labels.length > LABELS_SHOWN ? labels.slice(0, 1) : labels;
  const unlabelled = worktreesWithoutLabel(worktreeMarkers.value.get(hash), visible);
  const nearest =
    nearestBranch !== undefined && !uncommitted && labels.every(({ ref }) => ref.type === "tag")
      ? nearestBranch
      : undefined;
  const date = uncommitted ? null : getCommitDate(commit.date, age);
  const emphasized = isHead || uncommitted || expanded || selected || menuOpen;
  const background =
    expanded || selected
      ? "bg-row-selected hover:bg-row-selected-hover"
      : menuOpen
        ? "bg-row-hover"
        : isHead
          ? "bg-row-head hover:bg-row-hover"
          : "hover:bg-row-hover";

  /** The user arrived at this row: remember it and bring its dot into view. */
  function arrive(target: string) {
    focusedCommit.value = target;
    onRevealLane?.(target);
  }

  function menuEntries() {
    const entries = commitMenu(commit, table.current.messages);
    const filter = historyFilter.value;
    if ((filter.lines ?? "") !== "" && !uncommitted) {
      entries.push(null, lineChangesEntry(hash, filter));
    }
    if (commit.filePath) {
      entries.push(
        null,
        ...fileContextMenu(
          hash,
          commit.filePath,
          commit.previousPath ?? commit.filePath,
          commit.change?.startsWith("D") ?? false,
          historyFilter.value.path
        )
      );
    }
    return entries;
  }

  /** Open the details of this row, or of the uncommitted changes, which are never selected. */
  function activate() {
    if (uncommitted) {
      selectedCommits.value = [];
    }
    onSelect?.(hash);
  }

  function move(event: KeyboardEvent, row: HTMLTableRowElement, to: Move) {
    const { rows } = table.current;
    const at = rows.findIndex((entry) => entry.hash === hash);
    const turning = event.key.startsWith("Page");
    const target = rows[to(at, rows.length - 1, turning ? pageOf(row) : 0)];
    if (target === undefined) {
      return;
    }
    arrive(target.hash);
    if (target.hash !== UNCOMMITTED_CHANGES) {
      selectCommitRows(target, rows, false, event.shiftKey);
    } else if (!event.shiftKey) {
      selectedCommits.value = [];
    }
    const landing = row
      .closest("table")
      ?.querySelector<HTMLElement>(`tr[data-commit-hash=${JSON.stringify(target.hash)}]`);
    if (landing === undefined || landing === null) {
      return;
    }
    // A Page key turns the page: the rows scroll as far as the keyboard moves, so the row it
    // lands on is where the one it left was, and every row between has been in sight. Left to
    // the browser, the row would be brought to the middle and those before it never shown. A
    // row that was scrolled out of sight has no place to keep, and is left to the browser.
    const from = row.getBoundingClientRect();
    const sight = pageViewport();
    const turns = turning && from.bottom > sight.top && from.top < sight.bottom;
    if (!turns) {
      // Without `preventScroll`: the browser scrolls the row clear of the sticky headings.
      landing.focus();
      return;
    }
    const distance = landing.getBoundingClientRect().top - from.top;
    landing.focus({ preventScroll: true });
    scrollPageTo(pageScrollTop() + distance);
  }

  function onKeyDown(event: TargetedKeyboardEvent<HTMLTableRowElement>) {
    // Keys pressed on something inside the row, such as a label, are not the row's to handle.
    if (event.target !== event.currentTarget) {
      return;
    }
    const { key } = event;
    const to = MOVES.get(key);
    if (to !== undefined) {
      event.preventDefault();
      move(event, event.currentTarget, to);
    } else if (key === "Enter" || (key === " " && uncommitted)) {
      event.preventDefault();
      activate();
    } else if (key === " ") {
      event.preventDefault();
      selectCommitRows(commit, table.current.rows, true, event.shiftKey);
    } else if (key === "Escape" && expanded) {
      // Focus stays on this row, as it would after Escape inside the details.
      event.preventDefault();
      event.stopPropagation();
      closeCommitDetails();
    } else if (!uncommitted && (key === "ContextMenu" || (key === "F10" && event.shiftKey))) {
      event.preventDefault();
      const box = event.currentTarget.getBoundingClientRect();
      const at = new MouseEvent("contextmenu", {
        clientX: box.left + MENU_INSET,
        clientY: box.bottom
      });
      openContextMenu(at, source, menuEntries());
    } else {
      const { messages } = table.current;
      runRowShortcut(event, { commit, headBranch, messages, toggleDetails: activate });
    }
  }

  return (
    <tr
      class={`branch-focus-row group focus:outline-1 focus:-outline-offset-1 focus:outline-focus ${background} ${
        onSelect === undefined ? "" : "cursor-pointer"
      }`}
      style={{
        "--branch-colour": focusColour(colour, "normal"),
        "--branch-display-colour": focusColour(colour, relation, keepMergedBright, dimming)
      }}
      data-commit-hash={hash}
      data-branch-relation={relation === "merged" && keepMergedBright ? "direct" : relation}
      data-preview-branch={previewBranch}
      data-emphasized={String(emphasized)}
      data-day-start={dayStart ? "" : undefined}
      tabIndex={tabStop ? 0 : -1}
      draggable={uncommitted || !dragAndDropOn() ? undefined : true}
      aria-selected={uncommitted ? expanded : selected}
      aria-expanded={expanded}
      aria-label={commitRowLabel({
        commit,
        message,
        isHead,
        headBranch,
        push,
        conflicts,
        applied: applied !== undefined,
        nearest,
        age
      })}
      title={uncommitted ? l10n.viewWorkingTreeChanges : l10n.selectCommitsHint}
      onFocus={(event) => {
        if (event.target === event.currentTarget) {
          arrive(hash);
        }
      }}
      onClick={(event) => {
        arrive(hash);
        event.currentTarget.focus({ preventScroll: true });
        if (uncommitted) {
          activate();
          return;
        }
        const toggle = event.ctrlKey || event.metaKey;
        selectCommitRows(commit, table.current.rows, toggle, event.shiftKey);
        if (!toggle && !event.shiftKey) {
          onSelect?.(hash);
        }
      }}
      onContextMenu={
        uncommitted ? undefined : (event) => openContextMenu(event, source, menuEntries())
      }
      onKeyDown={onKeyDown}
    >
      <td class={CELL} />
      <td class={`${LINE} w-full max-w-0 pr-1 pl-2.5 ${isHead ? "shadow-head" : ""}`}>
        <div class="flex min-w-0 items-center">
          {isHead && <span class="mr-1.25 size-2.5 shrink-0 rounded-full border-2 border-graph" />}
          {push !== undefined && <PushDot state={push} />}
          {labels.length + unlabelled.length > 0 && (
            <span class="flex max-w-1/2 shrink-0 overflow-hidden">
              {visible.map(({ ref, remotes }) => (
                <RefLabel
                  key={`${ref.type}:${ref.name}`}
                  gitRef={ref}
                  active={ref.type === "head" && ref.name === headBranch}
                  remotes={remotes}
                  conflict={conflictForRef(ref, conflicts)}
                />
              ))}
              {labels.length > LABELS_SHOWN && (
                <MoreRefs hidden={labels.slice(1)} headBranch={headBranch} />
              )}
              {unlabelled.map((marker) => (
                <WorktreeLabel key={marker.path} marker={marker} />
              ))}
            </span>
          )}
          <span
            class={`min-w-0 truncate ${nearest === undefined || nearestAbove ? "flex-1" : ""}`}
            data-commit-message={uncommitted ? undefined : true}
            title={hoverCards && !uncommitted ? "" : message}
          >
            {isHead || uncommitted ? <b>{message}</b> : message}
          </span>
          {applied !== undefined && <AppliedMark equivalent={applied} />}
          {nearest !== undefined && !nearestAbove && (
            // Takes the room the message leaves, so the controls after it stay at the row's end.
            <span
              data-nearest-branch={nearest}
              class="mr-auto ml-2 max-w-1/3 shrink-0 truncate text-xs text-muted"
              title={l10n.nearestBranchTitle.replace("{0}", () => nearest)}
            >
              {l10n.nearestBranch.replace("{0}", () => nearest)}
            </span>
          )}
          {commit.signed === true && <SignedMark />}
          {!uncommitted && (
            <button
              type="button"
              tabIndex={-1}
              aria-haspopup="menu"
              aria-label={l10n.commitActions.replace("{0}", () => abbrevCommit(hash))}
              class={`ml-1 flex h-5 shrink-0 cursor-pointer items-center rounded-sm px-1 hover:bg-btn-hover ${
                menuOpen ? "" : "invisible group-hover:visible"
              }`}
              onClick={(event) => {
                event.stopPropagation();
                openContextMenu(event, source, menuEntries());
              }}
            >
              <KebabIcon class="size-3.5" />
            </button>
          )}
        </div>
      </td>
      {shown.includes(OPTIONAL_COLUMNS.date) && (
        <td class={CELL} title={date?.title}>
          {date?.value}
        </td>
      )}
      {shown.includes(OPTIONAL_COLUMNS.author) && (
        <td
          class={`${CELL} max-w-31`}
          title={uncommitted ? undefined : `${commit.author} <${commit.email}>`}
        >
          {uncommitted ? null : (
            <span class="flex min-w-0 items-center gap-1.5">
              <span
                aria-hidden="true"
                class="grid size-4 shrink-0 place-items-center rounded-full bg-btn-hover text-[9px] leading-none font-semibold"
              >
                {initials(commit.author)}
              </span>
              <span class="truncate">{commit.author}</span>
            </span>
          )}
        </td>
      )}
      {shown.includes(OPTIONAL_COLUMNS.commit) && (
        <td class={`${CELL} font-mono`} title={uncommitted ? undefined : hash}>
          {uncommitted ? null : abbrevCommit(hash)}
        </td>
      )}
      {showChanges && <ChangesCell hash={hash} class={CELL} />}
    </tr>
  );
}
