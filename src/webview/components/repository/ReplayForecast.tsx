import { useEffect, useState } from "preact/hooks";

import type { ReplayForecast, ReplayForecastQuery } from "@/backend/types";
import { abbrevCommit } from "@/backend/utils/string";
import { ConflictIcon } from "@/webview/components/ui/Icons";
import { selectedRepo } from "@/webview/lib/stores";
import { useRepositoryQuery } from "@/webview/lib/use-repository-query";
import { counted, format } from "@/webview/utils/format";

/** How long an editor's order must stay unchanged before its forecast is asked for, in ms. */
export const FORECAST_DELAY = 300;

/** Conflicted files named in a forecast at most; the rest are counted. */
const FILES_LISTED = 5;

export type ReplayOperation = "rebase" | "cherry-pick" | "revert";

/** The forecast of a query, or `pending` while it is being worked out. */
export type ForecastState = { forecast: ReplayForecast | null; pending: boolean };

/**
 * The forecast of `query`, asked for once `query` has stayed the same for `delay` ms. A changed
 * query gives up the request for the one before at once, which stops its Git processes.
 */
export function useReplayForecast(
  query: ReplayForecastQuery | null,
  delay = 0,
  repo = selectedRepo.value
): ForecastState {
  const key = JSON.stringify(query);
  const [settled, setSettled] = useState<ReplayForecastQuery | null>(delay === 0 ? query : null);
  useEffect(() => {
    if (delay === 0) {
      return;
    }
    setSettled(null);
    const timer = setTimeout(() => setSettled(query), delay);
    return () => clearTimeout(timer);
  }, [key]);
  const asked = delay === 0 ? query : settled;
  const result = useRepositoryQuery<"replayForecast">(asked, repo);
  const current = JSON.stringify(asked) === key && !result.loading;
  return {
    forecast: current ? (result.data?.forecast ?? null) : null,
    pending: query !== null && !current
  };
}

/** The first few of `files`, separated by commas, and how many more there are. */
export function forecastFiles(files: string[]) {
  const listed = files.slice(0, FILES_LISTED).join(", ");
  const more = files.length - FILES_LISTED;
  return more > 0
    ? `${listed} ${counted(more, window.l10n.conflictForecastMoreOne, window.l10n.conflictForecastMore)}`
    : listed;
}

function stopTemplate(operation: ReplayOperation, empty: boolean) {
  const l10n = window.l10n;
  if (operation === "revert") {
    return empty ? l10n.forecastRevertEmpty : l10n.forecastRevertStop;
  }
  if (operation === "cherry-pick") {
    return empty ? l10n.forecastCherryPickEmpty : l10n.forecastCherryPickStop;
  }
  return empty ? l10n.forecastRebaseEmpty : l10n.forecastRebaseStop;
}

function cleanText(operation: ReplayOperation, count: number) {
  const l10n = window.l10n;
  const [one, many] =
    operation === "revert"
      ? [l10n.forecastRevertsOne, l10n.forecastReverts]
      : [l10n.forecastReplaysOne, l10n.forecastReplays];
  return count === 1 ? one : many.replace("{0}", String(count));
}

/**
 * One line saying where `operation` would stop, and why, or that it would apply cleanly.
 * It only informs: nothing waits for it. The region stays in place while empty, so that a screen
 * reader announces the answer when it arrives.
 */
export function ReplayForecastLine({
  state,
  operation
}: {
  state: ForecastState;
  operation: ReplayOperation;
}) {
  const l10n = window.l10n;
  const { forecast, pending } = state;
  let content = null;
  let kind = "none";
  if (pending) {
    kind = "checking";
    content = <span class="text-muted">{l10n.forecastChecking}</span>;
  } else if (forecast?.skipped !== undefined) {
    kind = "skipped";
    content = (
      <span class="text-muted">
        {forecast.skipped === "limit" ? l10n.forecastSkippedLimit : l10n.forecastNeedsGit}
      </span>
    );
  } else if (forecast?.stop) {
    const { hash, subject, files, empty = false } = forecast.stop;
    kind = "stop";
    content = (
      <span class="flex items-start gap-1 text-git-conflict">
        <ConflictIcon class="mt-px size-3.5 shrink-0" />
        <span class="min-w-0 break-words">
          {format(
            stopTemplate(operation, empty),
            <>
              <code>{abbrevCommit(hash)}</code> {subject}
            </>,
            forecastFiles(files)
          )}
        </span>
      </span>
    );
  } else if (forecast !== null && forecast.replayed > 0) {
    kind = "clean";
    content = <span class="text-muted">{cleanText(operation, forecast.replayed)}</span>;
  }
  return (
    <span role="status" data-replay-forecast={kind} class="mt-2 block text-left text-xs">
      {content}
    </span>
  );
}

/** The forecast of `query` as one line, for a confirmation dialog. */
export function ReplayForecastFor({
  query,
  operation
}: {
  query: ReplayForecastQuery;
  operation: ReplayOperation;
}) {
  return <ReplayForecastLine state={useReplayForecast(query)} operation={operation} />;
}

/** The mark on an editor's entry where the replay would stop, with the files in conflict if any. */
export function ForecastStopMark({ stop }: { stop: NonNullable<ReplayForecast["stop"]> }) {
  return (
    <p data-forecast-stop class="flex items-start gap-1 text-xs text-git-conflict">
      <ConflictIcon class="mt-px size-3.5 shrink-0" />
      <span class="min-w-0 break-words">
        {stop.empty
          ? window.l10n.forecastStopsHereEmpty
          : format(window.l10n.forecastStopsHere, forecastFiles(stop.files))}
      </span>
    </p>
  );
}
