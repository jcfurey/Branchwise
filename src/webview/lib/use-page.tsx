import { useState } from "preact/hooks";

/** Rows a long list renders before **Show more**, unless it asks for another number. */
export const PAGE_SIZE = 200;

/** The first pages of `items`, `size` rows each, and a Show more button while more remain. */
export function usePage<T>(items: T[], size = PAGE_SIZE) {
  const [limit, setLimit] = useState(size);
  const more = items.length - limit;
  return {
    shown: more > 0 ? items.slice(0, limit) : items,
    more:
      more > 0 ? (
        <button
          type="button"
          class="w-full cursor-pointer px-3 py-1 text-left text-xs text-muted hover:text-fg hover:underline focus:outline-1 focus:outline-focus"
          onClick={() => setLimit(limit + size)}
        >
          {window.l10n.showMoreRefs
            .replace("{0}", String(Math.min(more, size)))
            .replace("{1}", String(more))}
        </button>
      ) : null
  };
}
