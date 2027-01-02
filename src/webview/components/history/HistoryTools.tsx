import { useMemo, useState } from "preact/hooks";

import type {
  BatchPlan,
  Comparison,
  FileRestorePlan,
  HistoryEntry,
  StagedPlan
} from "@/backend/types";
import {
  FORECAST_DELAY,
  ForecastStopMark,
  ReplayForecastLine,
  useReplayForecast
} from "@/webview/components/repository/ReplayForecast";
import { Button } from "@/webview/components/ui/Button";
import { Checkbox } from "@/webview/components/ui/Checkbox";
import { Select } from "@/webview/components/ui/Select";
import { activity } from "@/webview/lib/activity";
import {
  closeDialog,
  openContentDialog,
  openErrorDialog,
  openFormDialog
} from "@/webview/lib/dialogs";
import {
  emptyFilter,
  focusHistory,
  selectedCommits,
  selectionInGraphOrder,
  setHistoryFilter,
  showTab
} from "@/webview/lib/navigation";
import { requestPanelQuery, requestRepositoryQuery } from "@/webview/lib/queries";
import { sendRepositoryAction } from "@/webview/lib/repository-actions";
import { dialog, selectedRepo } from "@/webview/lib/stores";
import { moveButton, useListMove } from "@/webview/lib/use-list-move";
import { usePage } from "@/webview/lib/use-page";
import { useRepositoryQuery } from "@/webview/lib/use-repository-query";
import { format } from "@/webview/utils/format";

import { PageControls, QueryStatus, TextField } from "./QueryControls";

function HistoryRows({ entries }: { entries: HistoryEntry[] }) {
  return (
    <ul class="divide-y divide-line-soft">
      {entries.map((entry) => (
        <li key={entry.hash}>
          <button
            class="flex w-full cursor-pointer gap-3 px-2 py-2 text-left hover:bg-row-hover focus:outline-1 focus:outline-focus"
            onClick={() => {
              closeDialog();
              focusHistory(entry.hash);
            }}
            title={entry.hash}
          >
            {/* At the first line of a subject that wraps, not stretched along all of them. */}
            <code class="shrink-0 self-start text-muted">{entry.hash.slice(0, 8)}</code>
            <span class="min-w-0 break-words">{entry.message}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function UniqueCommits({ comparison, side }: { comparison: Comparison; side: "left" | "right" }) {
  const [offset, setOffset] = useState(0);
  const query = useRepositoryQuery<"compareCommits">(
    offset === 0
      ? null
      : { kind: "compareCommits", left: comparison.left, right: comparison.right, side, offset }
  );
  const page =
    offset === 0
      ? side === "left"
        ? comparison.leftOnly
        : comparison.rightOnly
      : query.data?.page;
  return (
    <section class="min-w-0 rounded border border-line-soft p-2">
      <h3 class="mb-2 font-semibold">
        {side === "left" ? window.l10n.onlyOnLeft : window.l10n.onlyOnRight}
      </h3>
      <QueryStatus loading={query.loading && !page} error={query.error} />
      {page && (
        <>
          {offset === 0 && page.entries.length === 0 && (
            <p class="px-2 text-muted">{window.l10n.none}</p>
          )}
          <HistoryRows entries={page.entries} />
        </>
      )}
      {/* The first page comes with the comparison. Any other is read once it is turned to, and its
          controls are there before it is. */}
      {(page || offset > 0) && (
        <PageControls
          offset={offset}
          count={page?.entries.length ?? 0}
          more={page?.more ?? false}
          loading={query.loading && !page}
          change={setOffset}
        />
      )}
    </section>
  );
}

/** The files that differ. Each opens its changes. */
function ComparedFiles({ comparison }: { comparison: Comparison }) {
  const page = usePage(comparison.files);
  return (
    <ul class="max-h-72 overflow-auto rounded border border-line-soft">
      {page.shown.map((file) => (
        <li key={file.after}>
          <button
            class="flex w-full cursor-pointer gap-3 px-3 py-1.5 text-left hover:bg-row-hover focus:outline-1 focus:outline-focus"
            onClick={() =>
              sendRepositoryAction({
                kind: "viewRangeFile",
                left: file.status === "A" ? null : comparison.base,
                right: file.status === "D" ? null : comparison.right,
                before: file.before,
                after: file.after
              })
            }
          >
            <code
              class={
                file.status === "A"
                  ? "text-git-added"
                  : file.status === "D"
                    ? "text-git-deleted"
                    : "text-git-modified"
              }
            >
              {file.status}
            </code>
            <span class="min-w-0 break-all">
              {file.before !== file.after ? `${file.before} → ${file.after}` : file.after}
            </span>
          </button>
        </li>
      ))}
      {page.more && <li>{page.more}</li>}
    </ul>
  );
}

export function CompareView({
  left: initialLeft,
  right: initialRight
}: {
  left: string;
  right: string;
}) {
  const [left, setLeft] = useState(initialLeft);
  const [right, setRight] = useState(initialRight);
  const [mergeBase, setMergeBase] = useState(false);
  const [request, setRequest] = useState({
    kind: "compare" as const,
    left: initialLeft,
    right: initialRight,
    mergeBase: false
  });
  const query = useRepositoryQuery<"compare">(request);
  const comparison = query.data?.comparison;
  // Kept until the next answer: typing a revision above must not draw a long list again.
  const files = useMemo(
    () => comparison && <ComparedFiles comparison={comparison} />,
    [comparison]
  );
  return (
    <div class="space-y-4 text-left">
      <form
        class="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          setRequest({ kind: "compare", left, right, mergeBase });
        }}
      >
        <div class="grid gap-3 sm:grid-cols-2">
          <TextField label={window.l10n.comparisonLeft} value={left} change={setLeft} />
          <TextField label={window.l10n.comparisonRight} value={right} change={setRight} />
        </div>
        <div class="flex flex-wrap items-center justify-between gap-3">
          <Checkbox
            label={window.l10n.compareFromBase}
            checked={mergeBase}
            onInput={(event) => setMergeBase(event.currentTarget.checked)}
          />
          <Button type="submit" variant="primary" disabled={!left.trim() || !right.trim()}>
            {window.l10n.compareSubmit}
          </Button>
        </div>
      </form>
      <QueryStatus loading={query.loading && !comparison} error={query.error} />
      {comparison && (
        <>
          <section>
            <div class="mb-2 flex flex-wrap items-center justify-between gap-2">
              <h3 class="font-semibold">
                {window.l10n.comparedFiles}{" "}
                <span class="text-muted">({comparison.files.length})</span>
              </h3>
              {comparison.files.length > 0 && (
                <Button
                  onClick={() =>
                    sendRepositoryAction({
                      kind: "viewRangeChanges",
                      base: comparison.base,
                      right: comparison.right,
                      files: comparison.files
                    })
                  }
                >
                  {window.l10n.openAllChanges}
                </Button>
              )}
            </div>
            <p class="mb-2 font-mono text-xs text-muted">
              {comparison.base.slice(0, 12)} ↔ {comparison.right.slice(0, 12)}
            </p>
            {comparison.files.length === 0 && <p>{window.l10n.identicalFiles}</p>}
            {files}
          </section>
          <div class="grid gap-3 md:grid-cols-2">
            <UniqueCommits
              key={comparison.left + comparison.right + "left"}
              comparison={comparison}
              side="left"
            />
            <UniqueCommits
              key={comparison.left + comparison.right + "right"}
              comparison={comparison}
              side="right"
            />
          </div>
        </>
      )}
    </div>
  );
}

export function openCompare(left = "HEAD", right = "HEAD") {
  openContentDialog(window.l10n.compareRevisions, <CompareView left={left} right={right} />, true);
}

/** The reflog has a tab of its own beside the graph. */
export function openReflog() {
  closeDialog();
  showTab("reflog");
}

export function openFileHistory(file: string, revision = "") {
  closeDialog();
  setHistoryFilter({ ...emptyFilter(), path: file, follow: true, revision });
}

/**
 * The commits that changed lines `start` to `end` of `file`, counted in the file at `revision`,
 * or at HEAD when it is empty. Git follows the lines across renames by itself.
 */
export function openLineHistory(file: string, start: number, end: number, revision = "") {
  closeDialog();
  setHistoryFilter({ ...emptyFilter(), path: file, lines: `${start},${end}`, revision });
}

function RestorePreview({ plan: initial, repo }: { plan: FileRestorePlan; repo: string }) {
  const [plan, setPlan] = useState(initial);
  const [changed, setChanged] = useState(false);
  const [checking, setChecking] = useState(false);
  // The native diff can become visible before the extension finishes opening it.
  const busy =
    checking || activity.value.some((entry) => entry.repo === repo && entry.finished === null);

  /**
   * Plan again with the same source and destination, since the file can change after planning,
   * even in the preview itself. `next` learns whether the file still matches what was shown.
   */
  function replan(next: (fresh: FileRestorePlan, unchanged: boolean) => void) {
    const owner = dialog.value;
    setChecking(true);
    requestPanelQuery(
      {
        kind: "restorePlan",
        source: plan.source,
        sourcePath: plan.sourcePath,
        destination: plan.destination
      },
      (data, error) => {
        if (dialog.value !== owner) {
          return;
        }
        setChecking(false);
        if (data?.kind !== "restorePlan") {
          openErrorDialog(window.l10n.unableToLoadRepository, error);
          return;
        }
        const unchanged = data.plan.snapshot === plan.snapshot;
        if (!unchanged) {
          setPlan(data.plan);
          setChanged(true);
        }
        next(data.plan, unchanged);
      },
      repo
    );
  }

  return (
    <div class="space-y-3 text-left">
      <p>
        {format(
          window.l10n.restoreFileConfirm,
          <b>{plan.destination}</b>,
          <code>{plan.source.slice(0, 12)}</code>
        )}
      </p>
      <p class="break-all text-muted">
        {window.l10n.restoreSource}: {plan.sourcePath}
      </p>
      {changed && (
        <p class="rounded border border-line p-2" role="status">
          {window.l10n.restorePlanChanged}
        </p>
      )}
      {plan.dirty && (
        <p class="rounded border border-line p-2" role="alert">
          {window.l10n.restoreDirty}
        </p>
      )}
      <div class="flex flex-wrap gap-2">
        <Button
          disabled={busy}
          onClick={() =>
            replan((fresh) =>
              sendRepositoryAction({ kind: "previewFileRestore", plan: fresh }, repo)
            )
          }
        >
          {window.l10n.restorePreview}
        </Button>
        <Button
          variant="primary"
          disabled={busy}
          onClick={() =>
            // A changed file is shown again for review instead of being restored.
            replan((fresh, unchanged) => {
              if (unchanged) {
                sendRepositoryAction({ kind: "restoreFile", plan: fresh }, repo);
              }
            })
          }
        >
          {window.l10n.restoreHistoricalFile}
        </Button>
      </div>
    </div>
  );
}

export function openRestoreFile(source: string, sourcePath: string, destination = sourcePath) {
  const repo = selectedRepo.value;
  if (!repo) {
    return;
  }
  openFormDialog({
    message: window.l10n.restoreHistoricalFile,
    inputs: [{ kind: "text", label: window.l10n.restoreDestination, value: destination }],
    action: window.l10n.restorePreview,
    source: null,
    onSubmit: ([target]) =>
      requestRepositoryQuery(
        { kind: "restorePlan", source, sourcePath, destination: target },
        (data) => {
          if (data.kind === "restorePlan") {
            openContentDialog(
              window.l10n.restoreHistoricalFile,
              <RestorePreview plan={data.plan} repo={repo} />
            );
          }
        },
        repo,
        window.l10n.restoreHistoricalFile
      )
  });
}

export function BatchEditor({
  plan,
  operation,
  repo
}: {
  plan: BatchPlan;
  operation: "cherry-pick" | "revert";
  repo: string;
}) {
  const [entries, setEntries] = useState(plan.entries);
  const [mainline, setMainline] = useState("1");
  const merges = entries.filter((entry) => entry.parentHashes.length > 1);
  const parentCount =
    merges.length > 0 ? Math.min(...merges.map((entry) => entry.parentHashes.length)) : 0;
  const { root, move, status } = useListMove(entries, setEntries);
  const title = operation === "revert" ? window.l10n.batchRevert : window.l10n.batchCherryPick;
  const forecast = useReplayForecast(
    {
      kind: "replayForecast",
      mode: operation === "revert" ? "revert" : "pick",
      onto: plan.head,
      commits: entries.map((entry) => entry.hash),
      ...(parentCount > 0 ? { mainline: Number(mainline) } : {})
    },
    FORECAST_DELAY,
    repo
  );
  const stop = forecast.forecast?.stop ?? null;
  return (
    <div ref={root} class="space-y-3 text-left">
      <p>
        <b>{plan.branch}</b> · <code>{plan.head.slice(0, 12)}</code>
      </p>
      <p class="text-muted">{window.l10n.batchOrderHint}</p>
      <ol class="divide-y divide-line-soft">
        {entries.map((entry, index) => (
          <li key={entry.hash} data-entry={entry.hash} class="space-y-2 py-2">
            <div class="flex gap-2">
              <span class="text-muted">{index + 1}.</span>
              <code>{entry.hash.slice(0, 8)}</code>
              <span class="break-words">{entry.message}</span>
            </div>
            {stop?.hash === entry.hash && <ForecastStopMark stop={stop} />}
            {entry.parentHashes.length > 1 && (
              <p class="break-all text-xs text-muted">
                {entry.parentHashes.map((hash, i) => `${i + 1}: ${hash.slice(0, 12)}`).join(" · ")}
              </p>
            )}
            <div class="flex gap-2">
              <Button
                {...moveButton(entry.hash, "earlier")}
                disabled={index === 0}
                onClick={() => move(index, -1)}
              >
                {window.l10n.moveEarlier}
              </Button>
              <Button
                {...moveButton(entry.hash, "later")}
                disabled={index === entries.length - 1}
                onClick={() => move(index, 1)}
              >
                {window.l10n.moveLater}
              </Button>
            </div>
          </li>
        ))}
      </ol>
      {status}
      {parentCount > 0 && (
        <label class="grid gap-2">
          {window.l10n.batchMainline}
          <Select
            value={mainline}
            onChange={setMainline}
            options={Array.from({ length: parentCount }, (_, i) => ({
              label: String(i + 1),
              value: String(i + 1)
            }))}
          />
        </label>
      )}
      <ReplayForecastLine state={forecast} operation={operation} />
      <Button
        variant="primary"
        onClick={() =>
          sendRepositoryAction(
            {
              kind: "batch",
              operation,
              plan: { ...plan, entries },
              mainline: parentCount ? Number(mainline) : 0
            },
            repo
          )
        }
      >
        {title}
      </Button>
    </div>
  );
}

export function openBatch(operation: "cherry-pick" | "revert") {
  const repo = selectedRepo.value;
  if (!repo || selectedCommits.value.length === 0) {
    return;
  }
  const ordered =
    operation === "cherry-pick" ? selectionInGraphOrder().toReversed() : selectionInGraphOrder();
  requestRepositoryQuery(
    { kind: "batchPlan", hashes: ordered.map((entry) => entry.hash) },
    (data) => {
      if (data.kind === "batchPlan") {
        openContentDialog(
          operation === "revert" ? window.l10n.batchRevert : window.l10n.batchCherryPick,
          <BatchEditor plan={data.plan} operation={operation} repo={repo} />,
          true
        );
      }
    },
    repo,
    operation === "revert" ? window.l10n.batchRevert : window.l10n.batchCherryPick
  );
}

function FixupPreview({ plan, repo }: { plan: StagedPlan; repo: string }) {
  return (
    <div class="space-y-3 text-left">
      <p>{format(window.l10n.fixupPreview, <code>{plan.target.slice(0, 12)}</code>)}</p>
      <ul class="max-h-72 overflow-auto rounded border border-line-soft p-2 font-mono text-xs">
        {plan.files.map((file) => (
          <li key={file} class="break-all py-1">
            {file}
          </li>
        ))}
      </ul>
      <Button variant="primary" onClick={() => sendRepositoryAction({ kind: "fixup", plan }, repo)}>
        {window.l10n.createFixup}
      </Button>
    </div>
  );
}

export function openFixup(target: string) {
  const repo = selectedRepo.value;
  if (!repo) {
    return;
  }
  requestRepositoryQuery(
    { kind: "stagedPlan", target },
    (data) => {
      if (data.kind === "stagedPlan") {
        openContentDialog(window.l10n.createFixup, <FixupPreview plan={data.plan} repo={repo} />);
      }
    },
    repo,
    window.l10n.createFixup
  );
}
