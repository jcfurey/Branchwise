import type { RefObject } from "preact";
import { useLayoutEffect } from "preact/hooks";

import { DESCRIPTION_COLUMN, OPTIONAL_COLUMNS } from "@/webview/constants";
import { chosenColumns, columnWidths, crowdedColumns, shownColumns } from "@/webview/lib/stores";
import {
  crowdedCells,
  DESCRIPTION_ROOM,
  GRAPH_COLUMN,
  MIN_COLUMN,
  MIN_DESCRIPTION
} from "@/webview/utils/columns";

/**
 * The width each optional cell took the last time it showed, which is what leaving it out gives
 * back and showing it again costs. Until a cell has been measured, a usual width stands in.
 */
const measured = new Map<number, number>([
  [OPTIONAL_COLUMNS.date, 134],
  [OPTIONAL_COLUMNS.author, 100],
  [OPTIONAL_COLUMNS.commit, 72]
]);

/** The width an optional cell last had, or usually has, for a column that is not on screen. */
export function lastWidth(cell: number): number {
  return measured.get(cell) ?? 0;
}

/**
 * The most the graph may take of a table's width, as a custom property. It is set on the
 * `<colgroup>` and on the header row, whose graph cells are all that reads it: set any higher, every
 * cell of every row would inherit it, and each change would work out the style of all of them.
 */
const GRAPH_ROOM = "--graph-room";

/** The room the last fit left the graph, or `Infinity` before there was one. */
export function graphRoom(columns: HTMLElement | null): number {
  const room = Number.parseFloat(columns?.style.getPropertyValue(GRAPH_ROOM) ?? "");
  return Number.isNaN(room) ? Infinity : room;
}

/**
 * Measure the header row, leave out the columns the table has no room for, and limit the graph to
 * the room that is left. Nothing is done while the table has no width, as before its first layout.
 */
function fit(container: HTMLElement, row: HTMLTableRowElement, columns: HTMLElement) {
  const available = container.clientWidth - parseFloat(getComputedStyle(container).paddingRight);
  if (!(available > 0)) {
    return;
  }
  let graph = 0;
  // Every column that is neither the graph nor the description, the Changes column included.
  let others = row.getBoundingClientRect().width;
  shownColumns.peek().forEach((cell, at) => {
    const width = row.cells.item(at)?.getBoundingClientRect().width ?? 0;
    if (cell === GRAPH_COLUMN) {
      graph = width;
      others -= width;
    } else if (cell === DESCRIPTION_COLUMN) {
      others -= width;
    } else if (measured.has(cell) && width > 0) {
      measured.set(cell, width);
    }
  });
  const room = available - others;
  // The graph gives way last, so the others are measured against the width it asks for, which may
  // be more than it has now.
  const asked = Number.parseFloat(columns.style.getPropertyValue("--col-graph"));
  const wanted = asked > graph ? asked : graph;
  const next = crowdedCells(chosenColumns.peek(), crowdedColumns.peek(), room - wanted, lastWidth);
  // Where the user sized the columns, the graph leaves the description no less than a drag may,
  // so that a boundary stays where it was dropped.
  const least = columnWidths.peek() === null ? DESCRIPTION_ROOM : MIN_DESCRIPTION;
  const limit = `${Math.max(MIN_COLUMN, room - least)}px`;
  columns.style.setProperty(GRAPH_ROOM, limit);
  row.style.setProperty(GRAPH_ROOM, limit);
  if (next.join() !== crowdedColumns.peek().join()) {
    crowdedColumns.value = next;
  }
}

/**
 * Keep the description readable in a narrow table: the ID, then the author, then the date give
 * way while it has too little room, then the graph, and all return when there is room again. The
 * user's choice of columns is left alone, and so are their widths. `graphColumn` is the width the
 * graph asks for while the browser sizes the table, and `changesColumn` whether the Changes
 * column shows: either can change with the table's own size staying as it is.
 */
export function useColumnFit(
  containerRef: RefObject<HTMLElement | null>,
  headRef: RefObject<HTMLTableRowElement | null>,
  columnsRef: RefObject<HTMLElement | null>,
  graphColumn: number,
  changesColumn: boolean
) {
  // Read during render, so that a new choice, new widths or a new fit are measured in turn. Each
  // pass moves the fit one way only, so the passes end.
  const chosen = chosenColumns.value;
  const widths = columnWidths.value;
  const shown = shownColumns.value;
  const refit = () => {
    if (containerRef.current !== null && headRef.current !== null && columnsRef.current !== null) {
      fit(containerRef.current, headRef.current, columnsRef.current);
    }
  };
  useLayoutEffect(refit, [chosen, widths, shown, graphColumn, changesColumn]);

  useLayoutEffect(() => {
    const container = containerRef.current;
    if (container === null || typeof ResizeObserver === "undefined") {
      return;
    }
    // Delivered after layout and before paint, so a resize never shows a crowded frame.
    const observer = new ResizeObserver(refit);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);
}
