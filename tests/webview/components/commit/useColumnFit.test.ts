// @vitest-environment jsdom
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useColumnFit } from "@/webview/components/commit/useColumnFit";
import type { ColumnResize } from "@/webview/components/commit/useColumnResize";
import { useColumnResize } from "@/webview/components/commit/useColumnResize";
import { setColumnShown } from "@/webview/lib/actions";
import {
  columnWidths,
  crowdedColumns,
  hiddenColumns,
  repoStates,
  selectedRepo,
  shownColumns
} from "@/webview/lib/stores";

import { setupWebviewTest } from "@tests/webview/test-utils";

setupWebviewTest();

// Cells by index: 0 graph, 1 description, 2 date, 3 author, 4 commit ID.
const NATURAL: Record<number, number> = { 0: 60, 2: 130, 3: 90, 4: 70 };
/** The description's narrowest: its heading. */
const NARROWEST = 110;

/** The Changes column, which is not one of the columns that give way. */
const CHANGES = 80;

/** The container's width, which the fake layout below divides among the cells. */
let width = 0;
let resized: () => void = () => {};
let resize: ColumnResize;

/** A property of the table's `<colgroup>`, in pixels, or `Infinity` while it is not set. */
function columnProperty(name: string) {
  const value = container.querySelector("colgroup")!.style.getPropertyValue(name);
  return value === "" ? Infinity : Number.parseFloat(value);
}

/** The width the CSS gives the graph: what it wants, up to the room it is left. */
function graphWidth() {
  const given = Math.min(columnProperty("--col-graph"), columnProperty("--graph-room"));
  // While the table sizes itself, the column is at least as wide as its heading.
  return columnWidths.peek() === null ? Math.max(NATURAL[0]!, given) : given;
}

/** What a browser would give each heading: the others their own width, the description the rest. */
function cellWidth(cell: HTMLElement) {
  if (cell.dataset.cell === "changes") {
    return CHANGES;
  }
  const stored = columnWidths.peek();
  const widthOf = (index: number) =>
    index === 0 ? graphWidth() : (stored?.[index - 1] ?? NATURAL[index] ?? 0);
  const index = Number(cell.dataset.cell);
  if (index !== 1) {
    return widthOf(index);
  }
  const others = shownColumns
    .peek()
    .filter((other) => other !== 1)
    .reduce((sum, other) => sum + widthOf(other), 0);
  const changes = container.querySelector("[data-cell=changes]") === null ? 0 : CHANGES;
  return Math.max(stored === null ? NARROWEST : 0, width - others - changes);
}

function Table({ graphColumn = 60, changes = false }: { graphColumn?: number; changes?: boolean }) {
  resize = useColumnResize(graphColumn);
  const { containerRef, columnsRef, headRef } = resize;
  useColumnFit(containerRef, headRef, columnsRef, graphColumn, changes);
  return h(
    "div",
    { ref: containerRef, "data-container": "" },
    h(
      "table",
      null,
      h("colgroup", { ref: columnsRef }),
      h(
        "thead",
        null,
        h(
          "tr",
          { ref: headRef },
          shownColumns.value.map((cell) => h("th", { key: cell, "data-cell": cell })),
          changes && h("th", { key: "changes", "data-cell": "changes" })
        )
      )
    )
  );
}

let container: HTMLDivElement;
beforeEach(() => {
  selectedRepo.value = "/repo";
  repoStates.value = {};
  crowdedColumns.value = [];
  width = 0;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(callback: () => void) {
        resized = callback;
      }
      observe() {}
      disconnect() {}
    }
  );
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(function (
    this: HTMLElement
  ) {
    return this.hasAttribute("data-container")
      ? width
      : this instanceof HTMLTableCellElement
        ? Math.round(cellWidth(this))
        : 0;
  });
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    const cells = this instanceof HTMLTableRowElement ? [...this.cells] : [this];
    const total = cells.reduce((sum, cell) => sum + cellWidth(cell), 0);
    return { width: total, height: 0, top: 0, left: 0, right: total, bottom: 0 } as DOMRect;
  });
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  crowdedColumns.value = [];
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Give the container this width, as dragging the editor's edge would. */
function setWidth(to: number) {
  width = to;
  act(() => resized());
}
const mount = (props: Parameters<typeof Table>[0] = {}) =>
  act(() => render(h(Table, props), container));
const cells = () =>
  [...container.querySelectorAll("th:not([data-cell=changes])")].map((cell) =>
    Number((cell as HTMLElement).dataset.cell)
  );
const shownWidth = (index: number) =>
  cellWidth(container.querySelector<HTMLElement>(`[data-cell="${index}"]`)!);
/** Store widths for the graph, the date, the author and the ID, as a drag does. */
const store = (...widths: Array<number>) => {
  repoStates.value = { "/repo": { columnWidths: widths } };
};

describe("fitting the columns to the table", () => {
  it("does nothing before the table has a width", () => {
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(crowdedColumns.value).toStrictEqual([]);
  });

  it("leaves out the ID, the author and the date as the table narrows, and returns them", () => {
    width = 900;
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);

    // 60 + 130 + 90 + 70 leave the description 190 of 540.
    setWidth(540);
    expect(cells()).toStrictEqual([0, 1, 2, 3]);
    setWidth(450);
    expect(cells()).toStrictEqual([0, 1, 2]);
    // Narrower than every column's own width: the table overflows, and the date goes as well.
    setWidth(300);
    expect(cells()).toStrictEqual([0, 1]);

    setWidth(450);
    expect(cells()).toStrictEqual([0, 1, 2]);
    setWidth(900);
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
  });

  it("fits a table that starts out narrow before it is shown", () => {
    width = 300;
    mount();
    expect(cells()).toStrictEqual([0, 1]);
  });

  it("leaves the user's choice of columns alone, and fits a new choice at once", () => {
    width = 540;
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3]);
    expect(hiddenColumns.value).toStrictEqual([]);

    // Without the author there is room for the ID again.
    act(() => setColumnShown("author", false));
    expect(hiddenColumns.value).toStrictEqual(["author"]);
    expect(cells()).toStrictEqual([0, 1, 2, 4]);
    act(() => setColumnShown("author", true));
    expect(cells()).toStrictEqual([0, 1, 2, 3]);
  });
});

describe("fitting the graph beside the description", () => {
  it("lets the other columns give way to the graph's lanes before the graph itself", () => {
    // The lanes need 240 pixels. With every column, the description has 900 - 530 = 370.
    width = 900;
    mount({ graphColumn: 240 });
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(shownWidth(0)).toBe(240);

    setWidth(700);
    expect(cells()).toStrictEqual([0, 1, 2, 3]);
    expect(shownWidth(0)).toBe(240);
    // Too narrow for the lanes and a readable description: only now is the graph clipped.
    setWidth(400);
    expect(cells()).toStrictEqual([0, 1]);
    expect([shownWidth(0), shownWidth(1)]).toStrictEqual([200, 200]);

    setWidth(900);
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(shownWidth(0)).toBe(240);
  });

  it("fits again when the graph needs more lanes, without waiting for a resize", () => {
    width = 600;
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    mount({ graphColumn: 160 });
    expect(cells()).toStrictEqual([0, 1, 2, 3]);
    expect(shownWidth(0)).toBe(160);
  });

  it("shows a stored width as far as there is room for it, and keeps what is stored", () => {
    store(437, 134, 100, 72);
    width = 1100;
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(shownWidth(0)).toBe(437);

    setWidth(420);
    expect(cells()).toStrictEqual([0, 1]);
    // A drag may leave the description 64 pixels, so that is what the graph leaves it too.
    expect([shownWidth(0), shownWidth(1)]).toStrictEqual([356, 64]);
    expect(columnWidths.value).toStrictEqual([437, 134, 100, 72]);

    setWidth(1100);
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(shownWidth(0)).toBe(437);
  });

  it("starts a resize from the width the graph shows, not the wider one stored", () => {
    store(437, 134, 100, 72);
    width = 420;
    mount();
    act(() => resize.nudge(0, new KeyboardEvent("keydown", { key: "ArrowLeft" })));
    expect(columnWidths.value).toStrictEqual([348, 134, 100, 72]);
    expect([shownWidth(0), shownWidth(1)]).toStrictEqual([348, 72]);
  });
});

describe("resizing while a column is left out", () => {
  /** The first resize of a table that sized itself, which stores a width for every column. */
  const nudgeGraph = () =>
    act(() => resize.nudge(0, new KeyboardEvent("keydown", { key: "ArrowRight" })));

  it("stores the width each column had before it gave way", () => {
    width = 900;
    mount();
    setWidth(300);
    expect(cells()).toStrictEqual([0, 1]);
    nudgeGraph();
    expect(columnWidths.value).toStrictEqual([68, 130, 90, 70]);

    setWidth(900);
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
    expect(shownWidth(2)).toBe(130);
  });

  it("stores the width a column had before it was hidden", () => {
    width = 900;
    mount();
    act(() => setColumnShown("date", false));
    nudgeGraph();
    expect(columnWidths.value).toStrictEqual([68, 130, 90, 70]);
  });
});

describe("fitting the columns around the Changes column", () => {
  it("makes room for it as soon as it is turned on, and takes the room back", () => {
    width = 600;
    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);

    // 80 pixels less leave the description 170 of 600.
    mount({ changes: true });
    expect(cells()).toStrictEqual([0, 1, 2, 3]);

    mount();
    expect(cells()).toStrictEqual([0, 1, 2, 3, 4]);
  });
});
