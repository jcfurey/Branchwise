import { useLayoutEffect, useRef, useState } from "preact/hooks";

/** Rows a long list renders before **Show more**, unless it asks for another number. */
export const PAGE_SIZE = 200;

const CONTROLS = "a[href], button, input, select, textarea, [tabindex]";

/**
 * A held Enter repeats on whatever has the focus, which is now the row that the last page began
 * with. Only a fresh press may use it.
 */
function blockHeldEnter(event: KeyboardEvent) {
  if (event.repeat && event.key === "Enter") {
    event.preventDefault();
  }
}

/** The first pages of `items`, `size` rows each, and a Show more button while more remain. */
export function usePage<T>(items: T[], size = PAGE_SIZE) {
  const [limit, setLimit] = useState(size);
  const more = items.length - limit;
  /** What came before Show more when it was pressed from the keyboard for the last page. */
  const before = useRef<Element | undefined>(undefined);
  useLayoutEffect(() => {
    // The button is gone, and the focus with it. It goes on to the first of the new rows.
    const controls = before.current ? [...document.querySelectorAll<HTMLElement>(CONTROLS)] : [];
    const next = controls.find((_, index) => controls[index - 1] === before.current);
    next?.addEventListener("keydown", blockHeldEnter);
    next?.focus();
    before.current = undefined;
  }, [limit]);
  const showMore = (event: MouseEvent) => {
    // A click that a key made has no count of presses.
    if (more <= size && event.detail === 0) {
      const controls = [...document.querySelectorAll(CONTROLS)];
      before.current = controls[controls.indexOf(event.currentTarget as Element) - 1];
    }
    setLimit(limit + size);
  };
  return {
    shown: more > 0 ? items.slice(0, limit) : items,
    more:
      more > 0 ? (
        <button
          type="button"
          class="w-full cursor-pointer px-3 py-1 text-left text-xs text-muted hover:text-fg hover:underline focus:outline-1 focus:outline-focus"
          onClick={showMore}
        >
          {window.l10n.showMoreRefs
            .replace("{0}", String(Math.min(more, size)))
            .replace("{1}", String(more))}
        </button>
      ) : null
  };
}
