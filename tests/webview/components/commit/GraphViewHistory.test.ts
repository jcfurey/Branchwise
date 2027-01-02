// @vitest-environment jsdom
import { act } from "preact/test-utils";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import type { HistoryFilter } from "@/backend/types";
import { commitMenuHintDismissed } from "@/webview/lib/hints";
import {
  emptyFilter,
  historyFilter,
  historyOffset,
  selectedCommits
} from "@/webview/lib/navigation";
import { repositoryRevision } from "@/webview/lib/repository-actions";
import * as stores from "@/webview/lib/stores";
import type { BranchDisplay } from "@/webview/types";

import { answerQuery, latestQuery, refuse, sentQueries } from "@tests/webview/protocol";
import { setupWebviewTest } from "@tests/webview/test-utils";

import {
  buttonNamed,
  chain,
  click,
  hideGraphView,
  replyWithPage,
  resetGraphView,
  showGraphView,
  view,
  withEnglish
} from "./graph-view-harness";

beforeAll(() => setupWebviewTest());
beforeEach(resetGraphView);
afterEach(hideGraphView);

function search(filter: Partial<HistoryFilter>) {
  historyFilter.value = { ...emptyFilter(), ...filter };
}

/** The text on each side of the filtered-history banner. */
function bannerTexts() {
  const hint = [...view().querySelectorAll("span")].find(
    (span) => span.textContent === "filteredHistoryHint"
  );
  expect(hint).toBeDefined();
  return [...hint!.parentElement!.children].map((child) => child.textContent);
}

const spinnerOnly = () =>
  view().querySelector("main [role=status]") !== null && view().querySelector("table") === null;

describe("the history status view", () => {
  it("waits for the first page, then shows the failure with Retry instead of the graph", () => {
    stores.commitList.value = chain("tip", "root");
    stores.commitHead.value = "tip";
    search({ text: "x" });
    showGraphView();

    expect(spinnerOnly()).toBe(true);
    expect(sentQueries("history")).toHaveLength(1);
    expect(latestQuery("history").params.query.filter.text).toBe("x");
    // Nothing to retry while the page is still on its way.
    expect(buttonNamed("retry")).toBeUndefined();

    act(() => refuse(latestQuery("history"), "boom"));
    expect(view().querySelector("main [role=alert]")?.textContent).toBe("boom");
    expect(view().querySelector("[data-graph-error]")).toBeNull();
    const main = view().querySelector("main")!;
    const retry = buttonNamed("retry")!;
    expect(retry.parentElement).toBe(main);
    expect(main.querySelector("[role=alert]")!.compareDocumentPosition(retry)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );

    click("retry");
    expect(repositoryRevision.value).toBeGreaterThan(0);
    expect(sentQueries("history")).toHaveLength(2);
    expect(spinnerOnly()).toBe(true);
    expect(buttonNamed("retry")).toBeUndefined();

    replyWithPage(chain("found"));
    expect(view().textContent).toContain("work on found");
  });

  it("keeps the rows of an unchanged search while it reloads, and replaces them on failure", () => {
    search({ author: "ada" });
    showGraphView();
    replyWithPage(chain("one", "two"));
    expect(view().querySelectorAll("tr[data-commit-hash]")).toHaveLength(2);

    act(() => {
      repositoryRevision.value++;
    });
    expect(view().querySelectorAll("tr[data-commit-hash]")).toHaveLength(2);
    expect(buttonNamed("retry")).toBeUndefined();

    act(() => refuse(latestQuery("history"), "bad revision"));
    expect(view().querySelector("table")).toBeNull();
    expect(view().querySelector("[role=alert]")?.textContent).toBe("bad revision");
  });

  it("ignores graph errors while a search is shown", () => {
    search({ text: "needle" });
    stores.graphErrors.value = { commits: "graph broke" };
    showGraphView();
    replyWithPage(chain("hit"));
    expect(view().querySelector("[data-graph-error]")).toBeNull();
    expect(view().textContent).toContain("work on hit");
  });

  it("does not ask for history in graph mode", () => {
    stores.commitList.value = chain("only");
    stores.commitHead.value = "only";
    // `follow` alone is no search.
    historyFilter.value = { ...emptyFilter(), follow: true };
    showGraphView();
    expect(sentQueries("history")).toHaveLength(0);
  });
});

describe("the history query", () => {
  it("sends the view's remote choices, the filter and the page", () => {
    stores.selectedBranch.value = "feature";
    search({ text: "needle" });
    showGraphView();
    expect(latestQuery("history").params.query).toEqual({
      kind: "history",
      showRemoteBranches: true,
      hiddenRemotes: [],
      filter: { ...emptyFilter(), text: "needle", revision: "refs/heads/feature" },
      offset: 0
    });
  });

  it.each<[BranchDisplay, string, string, string]>([
    ["filter", "remotes/origin/x", "", "refs/remotes/origin/x"],
    ["filter", "*", "", ""],
    ["focus", "remotes/origin/x", "", ""],
    ["ancestors", "main", "", ""],
    ["filter", "remotes/origin/x", "v1", "v1"]
  ])("in %s mode on %s with revision %j searches at %j", (display, branch, revision, expected) => {
    stores.branchDisplay.value = display;
    stores.selectedBranch.value = branch;
    search({ text: "t", revision });
    showGraphView();
    expect(latestQuery("history").params.query.filter.revision).toBe(expected);
  });

  it("starts a line history where its lines were counted, whatever branch is shown", () => {
    stores.branchDisplay.value = "filter";
    stores.selectedBranch.value = "feature";
    search({ path: "a.ts", lines: "2,4" });
    showGraphView();
    expect(latestQuery("history").params.query.filter).toMatchObject({
      lines: "2,4",
      revision: ""
    });
  });
});

describe("the filtered-history banner", () => {
  it.each<[Partial<HistoryFilter>, string]>([
    [{ path: "p" }, "p"],
    // A file history opened at a revision still names the file.
    [{ path: "dir/f.txt", revision: "abc" }, "dir/f.txt"],
    [{ author: "a" }, "filteredHistory"],
    [{ since: "2020-01-01" }, "filteredHistory"]
  ])("describes %j as %j", (filter, text) => {
    search(filter);
    showGraphView();
    replyWithPage(chain("match"));
    expect(bannerTexts()).toEqual([text, "filteredHistoryHint"]);
  });

  it.each([
    ["0123456789abcdef0123456789abcdef01234567", "History at 0123456789ab"],
    ["0123456789abcdef".repeat(4), "History at 0123456789ab"],
    ["0123456789abcdef", "History at 0123456789abcdef"],
    ["refs/heads/feature-x", "History at refs/heads/feature-x"],
    ["HEAD~3", "History at HEAD~3"],
    ["v$&1$$", "History at v$&1$$"]
  ])("names the revision %s in full unless it is a whole object name", (revision, text) => {
    withEnglish({ historyAt: "History at {0}", filteredHistoryHint: "hint" });
    search({ revision });
    showGraphView();
    replyWithPage(chain("match"));
    const scope = [...view().querySelectorAll("span")].find((span) =>
      span.textContent?.startsWith("History at")
    );
    expect(scope?.textContent).toBe(text);
  });

  it.each([
    ["10,20", "Lines 10–20 of src/a.ts"],
    ["7,7", "Line 7 of src/a.ts"]
  ])("names the lines %s of a line history and their file", (lines, text) => {
    withEnglish({
      lineOfFile: "Line {0} of {1}",
      linesOfFile: "Lines {0}–{1} of {2}",
      filteredHistoryHint: "hint"
    });
    search({ path: "src/a.ts", lines, revision: "abc" });
    showGraphView();
    replyWithPage(chain("match"));
    const hint = [...view().querySelectorAll("span")].find((span) => span.textContent === "hint");
    expect(hint?.previousElementSibling?.textContent).toBe(text);
  });
});

describe("history pages", () => {
  it("moves to the next page, clearing the selection and waiting for it", () => {
    search({ text: "paged" });
    showGraphView();
    const rows = chain("first", "second");
    replyWithPage(rows, true);
    act(() => {
      selectedCommits.value = [rows[0]!];
    });

    click("nextPage");
    expect(historyOffset.value).toBe(100);
    expect(selectedCommits.value).toEqual([]);
    expect(latestQuery("history").params.query.offset).toBe(100);
    expect(spinnerOnly()).toBe(true);

    replyWithPage(chain("third"));
    expect(buttonNamed("previousPage")?.disabled).toBe(false);
    expect(buttonNamed("nextPage")?.disabled).toBe(true);
  });

  it("says when nothing matches, above an empty table and without the commit hint", () => {
    stores.commitList.value = chain("graph-row");
    stores.commitHead.value = "graph-row";
    commitMenuHintDismissed.value = false;
    search({ text: "nothing" });
    showGraphView();
    replyWithPage([]);
    const message = [...view().querySelectorAll("p")].find(
      (p) => p.textContent === "noHistoryMatches"
    );
    expect(message).toBeDefined();
    const table = view().querySelector("table")!;
    expect(message!.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(view().querySelectorAll("tr[data-commit-hash]")).toHaveLength(0);
    expect(view().querySelector("[role=note]")).toBeNull();
  });

  it("offers each way to widen the search, and each searches again widened", () => {
    stores.commitList.value = chain("graph-row");
    stores.commitHead.value = "graph-row";
    stores.branchDisplay.value = "filter";
    stores.selectedBranch.value = "feature";
    search({ text: "fix.*parser", author: "ann", path: "src", regex: true });
    showGraphView();
    expect(latestQuery("history").params.query.filter.revision).toBe("refs/heads/feature");
    replyWithPage([]);
    const offered = () =>
      [...view().querySelectorAll<HTMLButtonElement>("[data-no-matches] button")].map(
        (button) => button.textContent
      );
    expect(offered()).toEqual([
      "searchAllBranches",
      "clearFiltersCount",
      "turnOffRegex",
      "searchChangesInstead"
    ]);

    click("turnOffRegex");
    expect(historyFilter.value).toMatchObject({ text: "fix.*parser", regex: false });
    replyWithPage([]);

    click("clearFiltersCount");
    expect(historyFilter.value).toMatchObject({ text: "fix.*parser", author: "", path: "" });
    replyWithPage([]);
    expect(offered()).toEqual(["searchAllBranches", "searchChangesInstead"]);

    click("searchChangesInstead");
    expect(historyFilter.value).toMatchObject({ text: "", changes: "fix.*parser" });
    replyWithPage([]);
    expect(offered()).toEqual(["searchAllBranches", "clearFiltersCount"]);

    click("searchAllBranches");
    expect(stores.selectedBranch.value).toBe("*");
    expect(latestQuery("history").params.query.filter).toMatchObject({
      revision: "",
      changes: "fix.*parser"
    });
  });

  it("counts the filled-in fields on the Clear filters button", () => {
    stores.commitList.value = chain("graph-row");
    stores.commitHead.value = "graph-row";
    withEnglish({ clearFiltersCount: "Clear filters ({0})" });
    search({ author: "ann", tag: "v1", since: "2024-01-01" });
    showGraphView();
    replyWithPage([]);
    expect(
      [...view().querySelectorAll("[data-no-matches] button")].map((button) => button.textContent)
    ).toEqual(["Clear filters (3)"]);
  });
});

describe("branches and tags matching the search", () => {
  it("lists them above the results, each opening the history at it", () => {
    search({ text: "rel", author: "ann" });
    showGraphView();
    act(() =>
      answerQuery(latestQuery("history"), {
        kind: "history",
        page: {
          entries: chain("found"),
          more: false,
          refs: ["refs/tags/release-1", "refs/remotes/origin/release"]
        }
      })
    );
    const chips = [...view().querySelectorAll<HTMLButtonElement>("button[title^='refs/']")];
    expect(chips.map((chip) => [chip.textContent, chip.title])).toStrictEqual([
      ["release-1", "refs/tags/release-1"],
      ["origin/release", "refs/remotes/origin/release"]
    ]);
    act(() => chips[0]!.click());
    expect(historyFilter.value).toStrictEqual({
      ...emptyFilter(),
      revision: "refs/tags/release-1"
    });
  });

  it("shows nothing when no names match", () => {
    search({ text: "rel" });
    showGraphView();
    replyWithPage(chain("found"));
    expect(view().querySelector("button[title^='refs/']")).toBeNull();
    expect(view().textContent).not.toContain("matchingRefs");
  });
});
