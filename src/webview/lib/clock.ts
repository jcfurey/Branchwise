import { signal } from "@preact/signals";

/** How often the page looks at the time again, in milliseconds. */
const TURN_MS = 60_000;

/** Bumped each time the clock turns. */
const turns = signal(0);

/**
 * The time in milliseconds since the epoch. A render, `computed` or effect that calls this runs
 * again each time the clock turns, so an age it shows does not stay at what it first was.
 */
export function now(): number {
  void turns.value;
  return Date.now();
}

/** Have everything that shows an age work it out again. */
export function turnClock(): void {
  turns.value = turns.peek() + 1;
}

/** Turn the clock, unless the page is hidden and nobody sees what it changes. */
function turnWhileSeen() {
  if (document.visibilityState !== "hidden") {
    turnClock();
  }
}

/**
 * Turn the clock once a minute while the page can be seen, and as soon as it can be seen again.
 * Returns the function that stops it.
 */
export function startClock(): () => void {
  const timer = setInterval(turnWhileSeen, TURN_MS);
  document.addEventListener("visibilitychange", turnWhileSeen);
  return () => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", turnWhileSeen);
  };
}
