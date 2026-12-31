// @vitest-environment jsdom

import { h, render } from "preact";
import { act } from "preact/test-utils";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { Comparison, HistoryEntry, RepositoryQueryData } from "@/backend/types";
import { CommitRow } from "@/webview/components/commit/CommitRow";
import { CompareView, openBatch, openRestoreFile } from "@/webview/components/history/HistoryTools";
import { SearchBar } from "@/webview/components/history/SearchBar";
import { RebaseEditor } from "@/webview/components/repository/RebaseEditor";
import { Dialog } from "@/webview/components/ui/Dialog";
import { openContentDialog, openErrorDialog } from "@/webview/lib/actions";
import { activity } from "@/webview/lib/activity";
import { handleActionResult } from "@/webview/lib/handler/action-result";
import {
  emptyFilter,
  enterNavigation,
  focusedCommit,
  historyFilter,
  leaveNavigation,
  savedFilters,
  saveHistoryFilter,
  selectedCommits,
  selectCommitRows,
  selectionInGraphOrder,
  setHistoryFilter
} from "@/webview/lib/navigation";
import {
  handleRepositoryQuery,
  repositoryRevision,
  requestPanelQuery,
  sendRepositoryAction
} from "@/webview/lib/repository-actions";
import { contextMenu, dialog, selectedRepo } from "@/webview/lib/stores";

import { tableOf } from "@tests/webview/components/commit/commit-view-fixtures";
import { vscodeApi } from "@tests/webview/setup";
import { setupWebviewTest } from "@tests/webview/test-utils";

let container: HTMLDivElement;
setupWebviewTest();
const row = (digit: string): HistoryEntry => ({
  hash: digit.repeat(40),
  parentHashes: [],
  author: "T",
  email: "t@t",
  date: 1,
  message: "commit " + digit,
  refs: []
});
const rows = [row("c"), row("b"), row("a")];
function lastRequest() {
  return vscodeApi.postMessage.mock.lastCall![0];
}
function respond(data: RepositoryQueryData, request = lastRequest()) {
  act(() =>
    handleRepositoryQuery({ repo: request.repo, requestId: request.requestId, data, status: null })
  );
}
function click(label: string) {
  const button = [...container.querySelectorAll("button")].find(
    (item) => item.textContent === label
  );
  if (!button) {
    throw new Error("Missing " + label);
  }
  act(() => button.click());
}

beforeEach(() => {
  vscodeApi.postMessage.mockClear();
  selectedRepo.value = "/history-test";
  enterNavigation("/history-test");
  setHistoryFilter(emptyFilter());
  selectedCommits.value = [];
  dialog.value = null;
  activity.value = [];
  contextMenu.value = null;
  container = document.createElement("div");
  document.body.append(container);
});
afterEach(() => {
  act(() => render(null, container));
  container.remove();
  vi.restoreAllMocks();
});

describe("history navigation and query lifetime", () => {
  it("keeps independent queries separate and discards cancelled and previous-repository replies", () => {
    const first = vi.fn();
    const second = vi.fn();
    const cancel = requestPanelQuery({ kind: "reflog", offset: 0 }, first);
    const old = lastRequest();
    requestPanelQuery({ kind: "workspace" }, second);
    const current = lastRequest();
    cancel();
    respond({ kind: "reflog", entries: [], more: false, refs: [], actions: [] }, old);
    respond({ kind: "workspace", entries: [] }, current);
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    requestPanelQuery({ kind: "workspace" }, first);
    const stale = lastRequest();
    selectedRepo.value = "/elsewhere";
    respond({ kind: "workspace", entries: [] }, stale);
    expect(first).not.toHaveBeenCalled();
  });

  it("saves filters and scroll separately for each repository", () => {
    setHistoryFilter({ ...emptyFilter(), text: "specific message", path: "src/file.ts" });
    saveHistoryFilter("My changes");
    Object.defineProperty(window, "scrollY", { configurable: true, value: 480 });
    leaveNavigation("/history-test");
    selectedRepo.value = "/second";
    enterNavigation("/second");
    expect(historyFilter.value.text).toBe("");
    setHistoryFilter({ ...emptyFilter(), author: "Other" });
    leaveNavigation("/second");
    selectedRepo.value = "/history-test";
    enterNavigation("/history-test");
    expect(historyFilter.value.text).toBe("specific message");
    expect(savedFilters.value.find((item) => item.name === "My changes")?.filter.path).toBe(
      "src/file.ts"
    );
    expect(vscodeApi.setState).toHaveBeenCalledWith(
      expect.objectContaining({
        navigation: expect.objectContaining({
          repos: expect.objectContaining({
            "/history-test": expect.objectContaining({ scroll: 480 })
          })
        })
      })
    );
    Object.defineProperty(window, "scrollY", { configurable: true, value: 0 });
  });

  it("applies the search form instead of limiting matches to loaded rows", () => {
    act(() => render(h(SearchBar, {}), container));
    const input = container.querySelector<HTMLInputElement>("[data-history-search]")!;
    act(() => {
      input.value = "old commit outside graph";
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    act(() => {
      container
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(historyFilter.value.text).toBe("old commit outside graph");
  });

  it("extends a range from a stable anchor and defaults cherry-pick order to graph ancestry", () => {
    selectCommitRows(rows[0]!, rows, false, false);
    selectCommitRows(rows[1]!, rows, false, true);
    selectCommitRows(rows[2]!, rows, false, true);
    expect(selectionInGraphOrder().map((entry) => entry.hash)).toEqual(
      rows.map((entry) => entry.hash)
    );
    openBatch("cherry-pick");
    expect(lastRequest().query.hashes).toEqual(rows.toReversed().map((entry) => entry.hash));
  });

  it("supports keyboard selection, details, and the context menu", () => {
    const select = vi.fn();
    act(() =>
      render(
        h(
          "table",
          {},
          h(
            "tbody",
            {},
            rows.map((entry, index) =>
              h(CommitRow, {
                commit: entry,
                table: tableOf(rows),
                tabStop: index === 0,
                isHead: false,
                headBranch: null,
                colour: undefined,
                expanded: false,
                onSelect: select
              })
            )
          )
        ),
        container
      )
    );
    const elements = container.querySelectorAll<HTMLTableRowElement>("tr");
    elements[0]!.focus();
    act(() => {
      elements[0]!.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
    });
    expect(document.activeElement).toBe(elements[1]);
    expect(focusedCommit.value).toBe(rows[1]!.hash);
    act(() => {
      elements[1]!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(select).toHaveBeenCalledOnce();
    act(() => {
      elements[1]!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "F10", shiftKey: true, bubbles: true })
      );
    });
    expect(contextMenu.value?.entries.some((entry) => entry?.title === "compareWith")).toBe(true);
  });
});

describe("previews, background actions and progress", () => {
  it("waits for the native restore preview to finish before accepting another action", () => {
    const plan = {
      source: "a".repeat(40),
      sourcePath: "old.txt",
      destination: "current.txt",
      snapshot: "snapshot",
      dirty: false
    };
    openRestoreFile(plan.source, plan.sourcePath, plan.destination);
    const form = dialog.value;
    if (form?.kind !== "form") {
      throw new Error("Expected restore form");
    }
    form.onSubmit([plan.destination]);
    respond({ kind: "restorePlan", plan });
    act(() => render(h(Dialog, {}), container));
    const original = dialog.value;
    const controls = () =>
      [...container.querySelectorAll("button")].filter((button) =>
        ["restorePreview", "restoreHistoricalFile"].includes(button.textContent!)
      );
    expect(controls()).toHaveLength(2);
    expect(controls().every((button) => !button.disabled)).toBe(true);
    click("restorePreview");
    expect(lastRequest().query).toEqual({
      kind: "restorePlan",
      source: plan.source,
      sourcePath: plan.sourcePath,
      destination: plan.destination
    });
    respond({ kind: "restorePlan", plan });
    const preview = lastRequest();
    expect(preview.action).toEqual({ kind: "previewFileRestore", plan });
    expect(dialog.value).toBe(original);
    expect(controls().every((button) => button.disabled)).toBe(true);
    vscodeApi.postMessage.mockClear();
    click("restorePreview");
    click("restoreHistoricalFile");
    expect(vscodeApi.postMessage).not.toHaveBeenCalled();
    act(() =>
      handleActionResult({
        command: "repositoryAction",
        requestId: preview.requestId,
        repo: preview.repo,
        status: null
      })
    );
    expect(dialog.value).toBe(original);
    expect(controls().every((button) => !button.disabled)).toBe(true);
    click("restoreHistoricalFile");
    respond({ kind: "restorePlan", plan });
    expect(lastRequest().action).toEqual({ kind: "restoreFile", plan });
  });

  it("plans again when the file changed after its preview, and restores only after review", () => {
    const plan = {
      source: "a".repeat(40),
      sourcePath: "old.txt",
      destination: "current.txt",
      snapshot: "before",
      dirty: false
    };
    const edited = { ...plan, snapshot: "after", dirty: true };
    openRestoreFile(plan.source, plan.sourcePath, plan.destination);
    const form = dialog.value;
    if (form?.kind !== "form") {
      throw new Error("Expected restore form");
    }
    form.onSubmit([plan.destination]);
    respond({ kind: "restorePlan", plan });
    act(() => render(h(Dialog, {}), container));
    expect(container.textContent).not.toContain("restoreDirty");

    // The file was edited, perhaps in the preview: Restore shows the new state instead.
    click("restoreHistoricalFile");
    respond({ kind: "restorePlan", plan: edited });
    expect(
      vscodeApi.postMessage.mock.calls.some(([message]) => message.action?.kind === "restoreFile")
    ).toBe(false);
    expect(container.textContent).toContain("restorePlanChanged");
    expect(container.textContent).toContain("restoreDirty");

    click("restorePreview");
    respond({ kind: "restorePlan", plan: edited });
    expect(lastRequest().action).toEqual({ kind: "previewFileRestore", plan: edited });
    act(() =>
      handleActionResult({
        command: "repositoryAction",
        requestId: lastRequest().requestId,
        repo: lastRequest().repo,
        status: null
      })
    );
    click("restoreHistoricalFile");
    respond({ kind: "restorePlan", plan: edited });
    expect(lastRequest().action).toEqual({ kind: "restoreFile", plan: edited });
  });

  it("keeps comparison open when a native diff finishes", () => {
    openContentDialog("Comparison", "files");
    const original = dialog.value;
    sendRepositoryAction({
      kind: "viewRangeFile",
      left: "a",
      right: "b",
      before: "file",
      after: "file"
    });
    const request = lastRequest();
    expect(dialog.value).toBe(original);
    handleActionResult({
      command: "repositoryAction",
      requestId: request.requestId,
      repo: request.repo,
      status: null
    });
    expect(dialog.value).toBe(original);
  });

  it("opens every compared file in one editor, keeping the comparison open", () => {
    act(() => render(h(CompareView, { left: "main", right: "topic" }), container));
    const files = [
      { status: "A", before: "new.txt", after: "new.txt" },
      { status: "R100", before: "a.txt", after: "b.txt" }
    ];
    const page = { entries: [], more: false };
    respond({
      kind: "compare",
      comparison: {
        left: "l".repeat(40),
        right: "r".repeat(40),
        base: "b".repeat(40),
        files,
        leftOnly: page,
        rightOnly: page
      }
    });
    click("openAllChanges");
    expect(lastRequest()).toMatchObject({
      command: "repositoryAction",
      repo: "/history-test",
      action: { kind: "viewRangeChanges", base: "b".repeat(40), right: "r".repeat(40), files }
    });
  });

  describe("a comparison", () => {
    const LEFT = "1".repeat(40);
    const RIGHT = "2".repeat(40);
    const commits = (from: number, count = 100) =>
      Array.from({ length: count }, (_, at) => ({
        ...row("d"),
        hash: String(from + at).padStart(40, "0")
      }));
    const comparison = (patch: Partial<Comparison> = {}): Comparison => ({
      left: LEFT,
      right: RIGHT,
      base: LEFT,
      files: [{ status: "M", before: "a.txt", after: "a.txt" }],
      leftOnly: { entries: [], more: false },
      rightOnly: { entries: commits(0), more: true },
      ...patch
    });
    const loading = () => container.querySelector("[role=status]") !== null;
    const button = (label: string) =>
      [...container.querySelectorAll("button")].find((item) => item.textContent === label)!;
    const files = () =>
      [...container.querySelectorAll("li")].filter((item) => item.querySelector("code + span"));
    const fileNames = () =>
      files()
        .map((item) => item.textContent)
        .filter((text) => text!.startsWith("M"));
    const type = (label: string, value: string) => {
      const field = [...container.querySelectorAll("label")]
        .find((item) => item.textContent === label)!
        .querySelector("input")!;
      act(() => {
        field.value = value;
        field.dispatchEvent(new Event("input", { bubbles: true }));
      });
    };

    beforeEach(() => {
      act(() => render(h(CompareView, { left: "main", right: "topic" }), container));
    });

    it("shows that it is read the first time and for other revisions, but not over a refresh", () => {
      expect(loading()).toBe(true);
      respond({ kind: "compare", comparison: comparison() });
      expect(loading()).toBe(false);

      const file = files()[0];
      act(() => {
        repositoryRevision.value++;
      });
      expect(loading()).toBe(false);
      expect(files()[0]).toBe(file);
      respond({ kind: "compare", comparison: comparison() });

      type("comparisonLeft", "v1");
      click("compareSubmit");
      expect(lastRequest().query).toMatchObject({ kind: "compare", left: "v1" });
      expect(loading()).toBe(true);
    });

    it("turns the page of one side's commits without losing the keyboard", () => {
      respond({ kind: "compare", comparison: comparison() });
      button("nextPage").focus();
      click("nextPage");
      expect(lastRequest().query).toMatchObject({ kind: "compareCommits", offset: 100 });
      expect(loading()).toBe(true);
      expect(document.activeElement).toBe(button("nextPage"));
      respond({ kind: "compareCommits", page: { entries: commits(100), more: true } });
      expect(document.activeElement).toBe(button("nextPage"));

      // The page stays as it is while it is read again after a refresh.
      act(() => {
        repositoryRevision.value++;
      });
      expect(loading()).toBe(false);
      expect(container.textContent).toContain("101–200");

      // The first page came with the comparison, so it is there at once.
      button("previousPage").focus();
      click("previousPage");
      expect(container.textContent).toContain("1–100");
      expect(document.activeElement).toBe(button("nextPage"));
    });

    it("lists 200 of many files at first, and opens all of them", () => {
      const changed = Array.from({ length: 450 }, (_, at) => ({
        status: "M",
        before: `src/${at}.ts`,
        after: `src/${at}.ts`
      }));
      respond({ kind: "compare", comparison: comparison({ files: changed }) });
      expect(fileNames()).toHaveLength(200);
      expect(container.querySelector("h3")!.textContent).toBe("comparedFiles (450)");
      click("showMoreRefs");
      expect(fileNames()).toHaveLength(400);
      click("openAllChanges");
      expect(lastRequest().action.files).toHaveLength(450);
    });

    it("does not draw the files again for each key typed in a revision field", () => {
      const status = vi.fn(() => "M");
      const file = { before: "a.txt", after: "a.txt" } as Comparison["files"][number];
      Object.defineProperty(file, "status", { get: status });
      respond({ kind: "compare", comparison: comparison({ files: [file] }) });
      expect(status).toHaveBeenCalled();
      status.mockClear();
      type("comparisonLeft", "v");
      type("comparisonLeft", "v1");
      type("comparisonRight", "v2");
      expect(status).not.toHaveBeenCalled();
      expect(files()).not.toHaveLength(0);
    });
  });

  it("offers no Open All Changes for revisions without file differences", () => {
    act(() => render(h(CompareView, { left: "main", right: "main" }), container));
    const page = { entries: [], more: false };
    const same = "s".repeat(40);
    respond({
      kind: "compare",
      comparison: {
        left: same,
        right: same,
        base: same,
        files: [],
        leftOnly: page,
        rightOnly: page
      }
    });
    expect(container.textContent).toContain("identicalFiles");
    expect(() => click("openAllChanges")).toThrow("Missing openAllChanges");
  });

  it("runs a submodule action in its parent while retaining the viewed repository", () => {
    selectedRepo.value = "/parent/child";
    sendRepositoryAction(
      { kind: "submodule", operation: "update", path: "child", recorded: "a".repeat(40) },
      "/parent"
    );
    const request = lastRequest();
    expect(request.repo).toBe("/parent");
    expect(selectedRepo.value).toBe("/parent/child");
    handleActionResult({
      command: "repositoryAction",
      requestId: request.requestId,
      repo: request.repo,
      status: null
    });
    expect(dialog.value).toBeNull();
    expect(activity.value[0]?.finished).not.toBeNull();
  });

  it("records completion after a dialog is hidden without replacing a newer form", () => {
    sendRepositoryAction({ kind: "recoverBranch", name: "recovered", hash: "a".repeat(40) });
    const request = lastRequest();
    openErrorDialog("newer");
    const original = dialog.value;
    handleActionResult({
      command: "repositoryAction",
      requestId: request.requestId,
      repo: request.repo,
      status: "Git failed"
    });
    expect(dialog.value).toBe(original);
    expect(activity.value[0]?.error).toBe("Git failed");
    expect(
      vscodeApi.postMessage.mock.calls.some(([message]) => message.command === "loadBranches")
    ).toBe(true);
  });

  it("preserves reword edits when arranging fixup commits", () => {
    const plan = {
      base: "base",
      head: "head",
      branch: "main",
      entries: [
        { hash: "a", message: "target", action: "pick" as const },
        { hash: "b", message: "other", action: "pick" as const },
        { hash: "c", message: "fixup! target", action: "pick" as const }
      ]
    };
    act(() => render(h(RebaseEditor, { plan, repo: "/history-test" }), container));
    const choice = container.querySelector("select")!;
    act(() => {
      choice.value = "reword";
      choice.dispatchEvent(new Event("change", { bubbles: true }));
    });
    const message = container.querySelector("textarea")!;
    act(() => {
      message.value = "edited title";
      message.dispatchEvent(new Event("input", { bubbles: true }));
    });
    click("arrangeAutosquash");
    act(() => {
      container
        .querySelector("form")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    });
    expect(lastRequest().action.plan.entries).toEqual([
      { hash: "a", message: "edited title", action: "reword" },
      { hash: "c", message: "fixup! target", action: "fixup" },
      plan.entries[1]
    ]);
  });

  it("shows errors with selectable text and a copy action", () => {
    openErrorDialog("Operation failed", "useful git details");
    act(() => render(h(Dialog, {}), container));
    expect(container.textContent).toContain("useful git details");
    expect(
      [...container.querySelectorAll("button")].some((button) => button.textContent === "copyError")
    ).toBe(true);
  });
});
