// @vitest-environment jsdom
import { effect } from "@preact/signals";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { now, startClock, turnClock } from "@/webview/lib/clock";
import { getCommitDate, getRelativeDate } from "@/webview/utils/date";

import { reconfigure } from "@tests/webview/components/commit/commit-view-fixtures";
import { setupWebviewTest } from "@tests/webview/test-utils";

const NOW = 1_700_000_000_000;
const MINUTE = 60_000;

let stops: Array<() => void> = [];
/** Runs `read` once now and again whenever what it read changes; returns every value it had. */
function follow<T>(read: () => T) {
  const values: T[] = [];
  stops.push(effect(() => void values.push(read())));
  return values;
}

beforeAll(() => setupWebviewTest());
beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  stops.forEach((stop) => stop());
  stops = [];
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("tells what reads the time once a minute, and stops when asked", () => {
  const times = follow(now);
  const stop = startClock();
  expect(times).toEqual([NOW]);
  vi.advanceTimersByTime(2 * MINUTE);
  expect(times).toEqual([NOW, NOW + MINUTE, NOW + 2 * MINUTE]);

  stop();
  vi.advanceTimersByTime(5 * MINUTE);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(times).toHaveLength(3);
});

it("rests while the page is hidden, and catches up as it is shown", () => {
  const times = follow(now);
  stops.push(startClock());
  const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
  document.dispatchEvent(new Event("visibilitychange"));
  vi.advanceTimersByTime(90 * MINUTE);
  expect(times).toEqual([NOW]);

  visibility.mockReturnValue("visible");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(times).toEqual([NOW, NOW + 90 * MINUTE]);
});

it("keeps ages current, and leaves dates that do not age alone", () => {
  const made = NOW / 1000 - 90;
  const ages = follow(() => getRelativeDate(made));
  const dates = follow(() => getCommitDate(made).value);
  vi.setSystemTime(NOW + 3 * 60 * MINUTE);
  turnClock();
  expect(ages).toEqual(["2 minutes ago", "3 hours ago"]);
  expect(dates).toHaveLength(1);

  const restore = reconfigure({ dateFormat: "Relative" });
  try {
    vi.setSystemTime(NOW + 5 * 60 * MINUTE);
    turnClock();
    expect(dates.slice(1)).toEqual(["3 hours ago", "5 hours ago"]);
  } finally {
    restore();
  }
});
