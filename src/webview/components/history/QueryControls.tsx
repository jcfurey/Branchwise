import type { ComponentChildren } from "preact";
import { useLayoutEffect, useRef } from "preact/hooks";

import { Button } from "@/webview/components/ui/Button";
import { INPUT_CLASS } from "@/webview/components/ui/Input";
import { Loading } from "@/webview/components/ui/Loading";
import { copyToClipboard } from "@/webview/lib/copy";

export function TextField({
  label,
  value,
  change,
  type = "text",
  children
}: {
  label: string;
  value: string;
  change: (value: string) => void;
  type?: "text" | "date";
  children?: ComponentChildren;
}) {
  const field = {
    class: INPUT_CLASS,
    value,
    onInput: (event: { currentTarget: HTMLInputElement }) => change(event.currentTarget.value)
  };
  return (
    <label class="grid min-w-0 gap-1 text-left text-ui">
      <span class="text-muted">{label}</span>
      {/* One input for each type: what an input may be told depends on its type. */}
      {type === "date" ? <input {...field} type="date" /> : <input {...field} type="text" />}
      {children}
    </label>
  );
}

export function QueryStatus({ loading, error }: { loading: boolean; error: string | null }) {
  if (loading) {
    return (
      <div class="p-4" role="status">
        <Loading />
      </div>
    );
  }
  if (!error) {
    return null;
  }
  return (
    <div class="space-y-2 rounded border border-line p-3">
      <p role="alert" class="break-words whitespace-pre-wrap select-text">
        {error}
      </p>
      <Button onClick={() => copyToClipboard(window.l10n.errorDetails, error)}>
        {window.l10n.copyError}
      </Button>
    </div>
  );
}

/**
 * What part of a paged list is on show, and the way to the pages beside it. A list that is
 * emptied while another page loads keeps these on screen with `loading`, so that the button
 * pressed keeps the keyboard; until the page is there, it turns no further one.
 */
export function PageControls({
  offset,
  count,
  more,
  loading = false,
  change
}: {
  offset: number;
  count: number;
  more: boolean;
  /** Whether the page at `offset` is still being read, so that `count` and `more` say nothing. */
  loading?: boolean;
  change: (offset: number) => void;
}) {
  const buttons = useRef<HTMLDivElement>(null);
  // At either end one button is disabled, and would lose the keyboard: the other one gets it.
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active instanceof HTMLButtonElement && active.disabled) {
      const group = buttons.current;
      if (group?.contains(active)) {
        group.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
      }
    }
  });
  // One page needs no way to another, and an empty one nothing at all: the list says so itself.
  const only = offset === 0 && !more && !loading;
  if (only && count === 0) {
    return null;
  }
  const last = loading ? "…" : offset + count;
  return (
    <div class="flex items-center justify-between gap-3 py-3 text-ui">
      <span class="text-muted">{count === 0 && !loading ? "0" : `${offset + 1}–${last}`}</span>
      {!only && (
        <div ref={buttons} class="flex gap-2">
          <Button
            busy={loading}
            disabled={offset === 0}
            onClick={() => change(Math.max(0, offset - 100))}
          >
            {window.l10n.previousPage}
          </Button>
          <Button busy={loading} disabled={!more && !loading} onClick={() => change(offset + 100)}>
            {window.l10n.nextPage}
          </Button>
        </div>
      )}
    </div>
  );
}
