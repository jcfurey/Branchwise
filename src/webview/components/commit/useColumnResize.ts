import type { RefObject } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { graphRoom, lastWidth } from "@/webview/components/commit/useColumnFit";
import { DESCRIPTION_COLUMN, RESIZABLE_COLUMNS } from "@/webview/constants";
import { saveColumnWidths, setColumnWidths } from "@/webview/lib/actions";
import { columnWidths, repoStates, selectedRepo, shownColumns } from "@/webview/lib/stores";
import { GRAPH_COLUMN, MIN_COLUMN, moveBoundary } from "@/webview/utils/columns";

export type ColumnResize = {
  /** Element that holds the table and what is drawn over it. */
  containerRef: RefObject<HTMLDivElement | null>;
  /**
   * The table's `<colgroup>`, whose style holds the widths that its `<col>` elements read. No row
   * is inside it, so a new width does not make the browser work out the style of every row.
   */
  columnsRef: RefObject<HTMLTableColElement | null>;
  /** Header row, whose cells show the widths the browser laid out. */
  headRef: RefObject<HTMLTableRowElement | null>;
  /** Whether a boundary follows the pointer. */
  resizing: boolean;
  /** Let the boundary after column `boundary` follow the pointer until the button is released. */
  startResize: (boundary: number, event: MouseEvent) => void;
  /** Move the boundary after column `boundary` one step for an arrow key. */
  nudge: (boundary: number, event: KeyboardEvent) => void;
};

/** Custom properties that size the `<col>` elements, in the order of the stored widths. */
const WIDTH_PROPERTIES = ["--col-graph", "--col-date", "--col-author", "--col-commit"];

/** Where the graph's width is in the stored widths. */
const GRAPH_SLOT = RESIZABLE_COLUMNS.indexOf(GRAPH_COLUMN);

/** Pixels one arrow key press moves a boundary. */
const KEY_STEP = 8;
const KEY_MOVES = new Map([
  ["ArrowLeft", -KEY_STEP],
  ["ArrowRight", KEY_STEP]
]);

/** A boundary following the pointer. Only one follows it at a time. */
type Drag = {
  /** Repository that keeps the widths. Selecting another one cancels the drag. */
  repo: string;
  boundary: number;
  /** Where the boundary is: at the press, then wherever the moves took it. */
  x: number;
  /** Widths on screen when the drag began. */
  start: Array<number>;
  /** Widths the drag reached. Still `start` until a move changes a width. */
  widths: Array<number>;
  /** Stored widths the drag replaced so that the table stopped sizing itself. */
  replaced?: { previous: Array<number> | null; written: Array<number> };
  /** Stop listening to the window. */
  stop: () => void;
};

/**
 * Width the browser gave the header cell of column `index`, padding included, or `undefined`
 * while that column is hidden. The header draws the shown columns only, in table order.
 */
function cellWidth(row: HTMLTableRowElement, index: number) {
  const at = shownColumns.peek().indexOf(index);
  if (at === -1) {
    return undefined;
  }
  const cell = row.cells.item(at);
  if (cell === null) {
    throw new Error(`The commit table header has no column ${index}`);
  }
  return cell.clientWidth;
}

/** Width of the description's header cell. The description is never hidden. */
function descriptionWidth(row: HTMLTableRowElement) {
  return cellWidth(row, DESCRIPTION_COLUMN) ?? 0;
}

/**
 * Widths a resize starts from: the stored ones, else the laid-out ones, in usable whole pixels. A
 * column that is not on screen keeps the width it last had. The graph starts from the width it is
 * shown at where the table has no room for the stored one, so that its boundary moves at once.
 */
function startingWidths(row: HTMLTableRowElement, columns: HTMLElement | null) {
  const widths =
    columnWidths.peek() ??
    RESIZABLE_COLUMNS.map((index) => cellWidth(row, index) ?? lastWidth(index));
  const room = graphRoom(columns);
  return widths.map((width, slot) => {
    const shown = slot === GRAPH_SLOT ? Math.min(width, room) : width;
    return Math.max(MIN_COLUMN, Math.round(shown));
  });
}

function sameWidths(a: Array<number>, b: Array<number>) {
  return a.length === b.length && a.every((width, index) => width === b[index]);
}

/**
 * Move `boundary` by `delta`, rounded to a whole pixel. Null when no width changes, which
 * includes a column under its minimum that could only be fixed by moving against the request.
 */
function resized(widths: Array<number>, boundary: number, delta: number, description: number) {
  const request = Math.round(delta);
  const shown = shownColumns.peek();
  const { widths: next, moved } = moveBoundary(widths, boundary, request, description, shown);
  const whole = next.map((width) => Math.round(width));
  if (Math.sign(moved) !== Math.sign(request) || sameWidths(whole, widths)) {
    return null;
  }
  return { widths: whole, moved };
}

/** Size every column, or only suggest the graph width while the browser sizes the table. */
function showWidths(columns: HTMLElement, widths: Array<number> | null, graphColumn: number) {
  const shown = widths?.map((width) => Math.max(MIN_COLUMN, width)) ?? [graphColumn];
  WIDTH_PROPERTIES.forEach((property, slot) => {
    const width = shown[slot];
    if (width === undefined) {
      columns.style.removeProperty(property);
    } else {
      columns.style.setProperty(property, `${width}px`);
    }
  });
}

/** Put back the stored widths a drag replaced, unless something else replaced them since. */
function restoreWidths({ repo, replaced }: Drag) {
  const state = repoStates.peek()[repo];
  if (replaced === undefined || state?.columnWidths !== replaced.written) {
    return;
  }
  repoStates.value = {
    ...repoStates.peek(),
    [repo]: { ...state, columnWidths: replaced.previous }
  };
}

/**
 * Resize the commit table columns by dragging or arrow keys on the boundaries between them. A
 * drag writes its widths straight to the `<colgroup>`, so the rows do not render again while the
 * pointer moves, except once when a table that sized itself switches to fixed widths. The widths
 * are saved on release.
 */
export function useColumnResize(graphColumn: number): ColumnResize {
  const containerRef = useRef<HTMLDivElement>(null);
  const columnsRef = useRef<HTMLTableColElement>(null);
  const headRef = useRef<HTMLTableRowElement>(null);
  const drag = useRef<Drag | null>(null);
  const latestGraphColumn = useRef(graphColumn);
  const [resizing, setResizing] = useState(false);
  // Read during render so that the table renders again when either changes.
  const repo = selectedRepo.value;
  const stored = columnWidths.value;

  /** A drag's widths win over the stored ones, so that a render in between cannot undo a move. */
  function apply() {
    const columns = columnsRef.current;
    const current = drag.current;
    if (columns !== null) {
      const moved = current !== null && current.widths !== current.start;
      showWidths(columns, moved ? current.widths : columnWidths.peek(), latestGraphColumn.current);
    }
  }

  function stopDrag(current: Drag) {
    current.stop();
    drag.current = null;
    setResizing(false);
  }

  /** End a drag and leave the widths as they were before it began. */
  function cancel(current: Drag) {
    stopDrag(current);
    restoreWidths(current);
    apply();
  }

  /** End a drag and save the widths it reached, if any changed. */
  function release(current: Drag) {
    if (selectedRepo.peek() !== current.repo || sameWidths(current.widths, current.start)) {
      cancel(current);
      return;
    }
    stopDrag(current);
    saveColumnWidths(current.widths);
  }

  function follow(current: Drag, event: MouseEvent) {
    if (selectedRepo.peek() !== current.repo) {
      cancel(current);
      return;
    }
    const row = headRef.current;
    if (row !== null) {
      const description = descriptionWidth(row);
      const next = resized(
        current.widths,
        current.boundary,
        event.clientX - current.x,
        description
      );
      if (next !== null) {
        current.x += next.moved;
        current.widths = next.widths;
        apply();
        // A table that sizes itself switches to these widths, which keeps the other columns in place.
        if (current.replaced === undefined && columnWidths.peek() === null) {
          const previous = repoStates.peek()[current.repo]?.columnWidths ?? null;
          current.replaced = { previous, written: next.widths };
          setColumnWidths(next.widths);
        }
      }
    }
    // The button went up where the webview could not see it, such as outside the panel.
    if ((event.buttons & 1) === 0) {
      release(current);
    }
  }

  function startResize(boundary: number, event: MouseEvent) {
    const row = headRef.current;
    const target = selectedRepo.peek();
    if (event.button !== 0 || drag.current !== null || row === null || target === undefined) {
      return;
    }
    event.preventDefault();
    const start = startingWidths(row, columnsRef.current);
    const onMove = (move: MouseEvent) => follow(current, move);
    const onEnd = () => release(current);
    const current: Drag = {
      repo: target,
      boundary,
      x: event.clientX,
      start,
      widths: start,
      stop: () => {
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onEnd);
        window.removeEventListener("blur", onEnd);
      }
    };
    // Listen now: a release can arrive before the next render.
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onEnd);
    window.addEventListener("blur", onEnd);
    drag.current = current;
    setResizing(true);
  }

  function nudge(boundary: number, event: KeyboardEvent) {
    const delta = KEY_MOVES.get(event.key);
    const row = headRef.current;
    if (
      delta === undefined ||
      row === null ||
      drag.current !== null ||
      selectedRepo.peek() === undefined
    ) {
      return;
    }
    event.preventDefault();
    const start = startingWidths(row, columnsRef.current);
    const next = resized(start, boundary, delta, descriptionWidth(row));
    if (next !== null) {
      saveColumnWidths(next.widths);
    }
  }

  // Widths chosen for one repository never reach another.
  useLayoutEffect(() => {
    const current = drag.current;
    if (current !== null && current.repo !== repo) {
      cancel(current);
    }
  }, [repo]);

  // Before paint, and before the caller's layout effects measure the columns.
  useLayoutEffect(() => {
    latestGraphColumn.current = graphColumn;
    apply();
  }, [stored, graphColumn]);

  useEffect(
    () => () => {
      const current = drag.current;
      if (current !== null) {
        current.stop();
        drag.current = null;
        restoreWidths(current);
      }
    },
    []
  );

  return { containerRef, columnsRef, headRef, resizing, startResize, nudge };
}
