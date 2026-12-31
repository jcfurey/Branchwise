// @vitest-environment jsdom
// How much of the commit view renders again for each kind of change. A row calls
// `getCommitDate` once per render, the graph calls `graphHeight` once per render and
// `branchStrokes` once per branch each time it builds its paths, and a cell of the Changes column
// calls `changeSummary` once per render, so counting those calls counts the work.
import { batch } from "@preact/signals";
import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { ConflictForecastEntry, HistoryEntry, RepositoryQuery } from "@/backend/types";
import { CommitTable } from "@/webview/components/commit/CommitTable";
import { branchStrokes } from "@/webview/graph/strokes";
import { graphHeight } from "@/webview/graph/utils";
import { turnClock } from "@/webview/lib/clock";
import { focusedCommit, selectedCommits } from "@/webview/lib/navigation";
import { handleRepositoryQuery } from "@/webview/lib/repository-actions";
import { contextMenu, dialog, expandedCommit, selectedRepo } from "@/webview/lib/stores";
import { changeSummary } from "@/webview/utils/changes";
import { getCommitDate } from "@/webview/utils/date";

import {
  attachHost,
  entry,
  reconfigure,
  speak,
  stubResizeObserver
} from "@tests/webview/components/commit/commit-view-fixtures";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

vi.mock("@/webview/utils/date", async (original) => {
  const actual = await original<typeof import("@/webview/utils/date")>();
  return { ...actual, getCommitDate: vi.fn(actual.getCommitDate) };
});
vi.mock("@/webview/graph/strokes", async (original) => {
  const actual = await original<typeof import("@/webview/graph/strokes")>();
  return { ...actual, branchStrokes: vi.fn(actual.branchStrokes) };
});
vi.mock("@/webview/graph/utils", async (original) => {
  const actual = await original<typeof import("@/webview/graph/utils")>();
  return { ...actual, graphHeight: vi.fn(actual.graphHeight) };
});
vi.mock("@/webview/utils/changes", async (original) => {
  const actual = await original<typeof import("@/webview/utils/changes")>();
  return { ...actual, changeSummary: vi.fn(actual.changeSummary) };
});

/** Twenty commits in two interleaved lines, each dated by its position so a render names its row. */
const ROWS: Array<HistoryEntry> = Array.from({ length: 20 }, (_, index) =>
  entry(`r${index}`, index < 18 ? [`r${index + 2}`] : [], { date: 1_000 + index })
);
const FOCUS = {
  direct: ROWS.filter((_row, index) => index % 2 === 0).map((row) => row.hash),
  merged: []
};

const rowDates = vi.mocked(getCommitDate);
const strokes = vi.mocked(branchStrokes);
const heights = vi.mocked(graphHeight);
let host: HTMLDivElement;

/** Rows that rendered since the last check, by index. */
function renderedRows() {
  const rows = rowDates.mock.calls.map(([date]) => date - 1_000);
  rowDates.mockClear();
  return rows;
}

function pathsRebuilt() {
  const built = strokes.mock.calls.length > 0;
  strokes.mockClear();
  return built;
}

/** How often the graph rendered since the last check. */
function graphRenders() {
  const count = heights.mock.calls.length;
  heights.mockClear();
  return count;
}

function drawTable(
  commits = ROWS,
  focus: typeof FOCUS | null = FOCUS,
  head: string | null = commits[0]!.hash
) {
  act(() => render(h(CommitTable, { commits, head, headBranch: null, focus }), host));
}

const row = (index: number) => host.querySelectorAll<HTMLTableRowElement>("tbody tr")[index]!;
const press = (index: number, key: string, init: KeyboardEventInit = {}) =>
  act(() => {
    row(index).dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init })
    );
  });
const selection = () => selectedCommits.value.map((commit) => commit.hash);

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  speak();
  stubResizeObserver();
  vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  selectedRepo.value = "/repo";
  contextMenu.value = null;
  dialog.value = null;
  expandedCommit.value = null;
  focusedCommit.value = null;
  selectedCommits.value = [];
  host = attachHost();
  drawTable();
  renderedRows();
  pathsRebuilt();
});
afterEach(() => {
  act(() => render(null, host));
  host.remove();
  contextMenu.value = null;
  dialog.value = null;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders only the row whose menu opens or closes", () => {
  act(() => {
    contextMenu.value = { x: 0, y: 0, entries: [], source: "commit:r7" };
  });
  expect(renderedRows()).toEqual([7]);

  // The menu hands over to a form dialog of the same row in one step, as `showDialog` does:
  // nothing to show differently.
  act(() =>
    batch(() => {
      contextMenu.value = null;
      dialog.value = {
        kind: "form",
        message: "",
        inputs: [],
        action: "",
        onSubmit: () => {},
        source: "commit:r7",
        token: 1
      };
    })
  );
  expect(renderedRows()).toEqual([]);

  act(() => {
    dialog.value = null;
    contextMenu.value = { x: 0, y: 0, entries: [], source: "ref:head:main" };
  });
  expect(renderedRows()).toEqual([7]);

  act(() => {
    contextMenu.value = null;
  });
  expect(renderedRows()).toEqual([]);
  expect(pathsRebuilt()).toBe(false);
});

it("renders no row and keeps the paths while the pointer moves over rows", () => {
  const fill = (index: number) =>
    host.querySelectorAll("[data-graph-viewport] circle")[index]!.getAttribute("fill");
  const dimmed = fill(5);

  for (const index of [5, 6, 5, 11]) {
    act(() => {
      row(index).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
  }
  expect(fill(11)).not.toBe(dimmed);
  expect(fill(5)).toBe(dimmed);

  act(() => {
    host.querySelector("table")!.dispatchEvent(new MouseEvent("mouseleave"));
  });
  expect(renderedRows()).toEqual([]);
  expect(pathsRebuilt()).toBe(false);
});

it("builds the paths again only when they can change", () => {
  act(() => {
    selectedCommits.value = [ROWS[3]!];
    focusedCommit.value = "r3";
  });
  expect(pathsRebuilt()).toBe(false);

  drawTable();
  expect(pathsRebuilt()).toBe(false);

  act(() => {
    expandedCommit.value = "r3";
  });
  expect(pathsRebuilt()).toBe(true);

  drawTable(ROWS, { direct: ["r1"], merged: [] });
  expect(pathsRebuilt()).toBe(true);

  drawTable(structuredClone(ROWS), { direct: ["r1"], merged: [] });
  expect(pathsRebuilt()).toBe(true);
});

it("renders only the rows that a reload changed, and lets the others act on the new list", () => {
  drawTable(ROWS, null);
  renderedRows();
  // A branch label moved. `reuseRows` keeps the object of every row that is the same.
  const labelled = {
    ...ROWS[4]!,
    refs: [{ hash: "r4", name: "topic", type: "head" as const }]
  };
  const moved = ROWS.with(4, labelled);
  drawTable(moved, null);
  expect(renderedRows()).toEqual([4]);

  // Two commits on top: they are drawn, and the row that was HEAD.
  const top = [entry("n1", ["n0"], { date: 1_101 }), entry("n0", ["r0"], { date: 1_100 })];
  drawTable([...top, ...moved], null);
  expect(renderedRows()).toEqual([101, 100, 0]);

  // Load Older Commits draws only the rows it adds.
  const older = entry("r20", [], { date: 1_020 });
  drawTable([...top, ...moved, older], null);
  expect(renderedRows()).toEqual([20]);

  // Rows that did not render still move to, and extend over, the rows there are now.
  press(2, "ArrowUp");
  expect(focusedCommit.value).toBe("n0");
  expect(selection()).toEqual(["n0"]);
  act(() => {
    row(7).dispatchEvent(new MouseEvent("click", { bubbles: true, shiftKey: true }));
  });
  expect(selectedCommits.value).toEqual([top[1], ...moved.slice(0, 6)]);
  expect(selectedCommits.value).toContain(labelled);
  press(21, "End");
  expect(focusedCommit.value).toBe("r20");
});

it("redraws only rows with a conflict mark to show or remove when the forecast arrives", () => {
  const commits = ROWS.slice();
  for (const [index, type] of [
    [3, "tag"],
    [5, "head"],
    [7, "remote"]
  ] as const) {
    const commit = commits[index]!;
    commits[index] = { ...commit, refs: [{ hash: commit.hash, type, name: "origin/topic" }] };
  }
  const forecast = (conflicts: ConflictForecastEntry[]) =>
    act(() => render(h(CommitTable, { commits, head: null, headBranch: null, conflicts }), host));
  drawTable(commits, null, null);
  renderedRows();

  forecast([]);
  expect(renderedRows()).toEqual([]);
  const conflict = { branch: "origin/topic", files: ["a"], committer: "Ada", date: 0 };
  forecast([{ ...conflict, remote: true }]);
  expect(renderedRows()).toEqual([7]);
  expect(row(7).querySelector("[data-conflicts]")).not.toBeNull();
  forecast([{ ...conflict, remote: false }]);
  expect(renderedRows()).toEqual([5, 7]);
  expect(row(7).querySelector("[data-conflicts]")).toBeNull();
  expect(row(5).querySelector("[data-conflicts]")).not.toBeNull();
  forecast([]);
  expect(renderedRows()).toEqual([5]);
});

it("opens the details of the row that was clicked, without drawing the others", () => {
  drawTable(ROWS, null);
  renderedRows();
  act(() => row(6).click());
  expect(expandedCommit.value).toBe("r6");
  // The row itself, and the one Tab entered the table at until now.
  expect(new Set(renderedRows())).toEqual(new Set([0, 6]));
});

it("renders only the row that joins or leaves a large selection", () => {
  act(() => {
    selectedCommits.value = ROWS.slice(0, 12);
  });
  renderedRows();
  act(() => {
    selectedCommits.value = [...ROWS.slice(0, 12), ROWS[15]!];
  });
  expect(renderedRows()).toEqual([15]);
  act(() => {
    selectedCommits.value = [...ROWS.slice(1, 12), ROWS[15]!];
  });
  expect(renderedRows()).toEqual([0]);
});

it("renders only the rows whose age reads differently once the clock turns", () => {
  vi.useFakeTimers({ now: 1_700_000_000_000, toFake: ["Date"] });
  try {
    const minutesAgo = (count: number) => 1_700_000_000 - count * 60;
    const commits = [
      entry("a", ["b"], { date: minutesAgo(2) }),
      entry("b", ["c"], { date: minutesAgo(3 * 24 * 60) }),
      entry("c", [], { date: minutesAgo(9) })
    ];
    drawTable(commits, null);
    rowDates.mockClear();
    vi.setSystemTime(1_700_000_060_000);
    act(() => turnClock());
    expect(rowDates.mock.calls.map(([date]) => date)).toEqual([commits[0]!.date, commits[2]!.date]);
    expect(row(0).getAttribute("aria-label")).toContain("3 minutes ago");
  } finally {
    vi.useRealTimers();
  }
});

it("leaves the graph alone while nothing in it is dimmed", () => {
  drawTable(ROWS, null);
  graphRenders();
  const colours = () =>
    [...host.querySelectorAll("[data-graph-viewport] circle")].map((dot) =>
      dot.getAttribute("fill")
    );
  const before = colours();

  act(() => {
    row(5).dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  });
  act(() => row(3).focus());
  press(3, "ArrowDown", { shiftKey: true });
  act(() => {
    contextMenu.value = { x: 0, y: 0, entries: [], source: "commit:r7" };
  });
  expect(selection()).toEqual(["r4"]);
  expect(graphRenders()).toBe(0);
  expect(colours()).toEqual(before);

  // Once a focus dims it, the dots of all of these rows show in full, the hovered one included.
  drawTable(ROWS, { direct: ["r2"], merged: [] });
  const full = colours()[2];
  expect([4, 5, 7].map((index) => colours()[index])).toEqual([full, full, full]);
  expect(colours()[9]).not.toBe(full);
});

it("renders only the Changes cells that an answer has counts for", () => {
  const restore = reconfigure({ showChangesColumn: true });
  const summaries = vi.mocked(changeSummary);
  const answer = (hashes: string[]) => {
    type Read = { repo: string; requestId: string; query?: RepositoryQuery };
    const sent = vscodeApi.postMessage.mock.calls
      .map(([message]) => message as Read)
      .findLast((message) => message.query?.kind === "commitStats")!;
    const counts = { files: 1, additions: 2, deletions: 3, body: "", bodyCut: false };
    summaries.mockClear();
    act(() =>
      handleRepositoryQuery({
        repo: sent.repo,
        requestId: sent.requestId,
        data: {
          kind: "commitStats",
          stats: Object.fromEntries(hashes.map((hash) => [hash, counts]))
        },
        status: null
      })
    );
  };
  try {
    vscodeApi.postMessage.mockClear();
    const commits = Array.from({ length: 6 }, (_, index) => entry(`stat${index}`));
    drawTable(commits, null);
    answer(["stat1", "stat2"]);
    expect(host.querySelectorAll("[data-changes] .tabular-nums")).toHaveLength(2);
    expect(summaries).toHaveBeenCalledTimes(2);

    // More rows are read: the cells that have their counts stay as they are.
    vscodeApi.postMessage.mockClear();
    drawTable([...commits, entry("stat6")], null);
    answer(["stat6"]);
    expect(row(6).querySelector("[data-changes]")!.textContent).toBe("+2 −3");
    expect(summaries).toHaveBeenCalledTimes(1);
  } finally {
    act(() => restore());
  }
});
