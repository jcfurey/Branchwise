import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";

import type { HostFeatures } from "@/types";
import type { ContextMenuEntry } from "@/webview/types";

/** What the page's host can do. VS Code, which the page expects until told otherwise, does all. */
export const hostFeatures = signal<HostFeatures>({ actions: true, editorViews: true });

/** Buttons that change a repository, left out of a window that only shows it. */
export function Acts({ children }: { children: ComponentChildren }) {
  return hostFeatures.value.actions ? children : null;
}

/**
 * The entries of a menu that the host can carry out. A window that only shows the repository
 * keeps those marked as looking, and the dividers that still have entries on both sides.
 */
export function offered(entries: Array<ContextMenuEntry>): Array<ContextMenuEntry> {
  if (hostFeatures.value.actions) {
    return entries;
  }
  const kept: Array<ContextMenuEntry> = [];
  for (const entry of entries) {
    if (entry === null ? kept.length > 0 && kept.at(-1) !== null : entry.looks) {
      kept.push(entry);
    }
  }
  return kept.at(-1) === null ? kept.slice(0, -1) : kept;
}
