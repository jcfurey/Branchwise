import { useEffect } from "preact/hooks";

import { openShortcutSheet } from "@/webview/components/ui/ShortcutSheet";
import { focusSearch } from "@/webview/lib/focus";
import { activeTab, leaveNavigation, restoreScroll } from "@/webview/lib/navigation";
import { onPageScroll } from "@/webview/lib/page-scroll";
import { keyMatches, shortcutFor } from "@/webview/lib/shortcuts";
import { contextMenu, dialog, selectedRepo } from "@/webview/lib/stores";

export function NavigationEffects() {
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const save = () => {
      // Only the graph's position is kept: the other tabs scroll pages of their own.
      if (restoreScroll.value === null && activeTab.value === "graph") {
        leaveNavigation(selectedRepo.value);
      }
    };
    const scroll = () => {
      clearTimeout(timer);
      timer = setTimeout(save, 200);
    };
    const key = (event: KeyboardEvent) => {
      if (dialog.value || contextMenu.value) {
        return;
      }
      const input =
        event.target instanceof Element &&
        event.target.closest("input, textarea, select, [contenteditable]");
      // With Shift or Alt, or with Ctrl and Cmd together, it is a shortcut of VS Code's or of the
      // system's, such as Find in Files. A `/` counts however the keyboard layout types it.
      const find = keyMatches({ key: "f", mod: true }, event) && event.ctrlKey !== event.metaKey;
      if (find || (!input && event.key === "/")) {
        event.preventDefault();
        focusSearch();
      } else if (shortcutFor(event, "page")?.id === "shortcutSheet") {
        event.preventDefault();
        if (!event.repeat) {
          openShortcutSheet();
        }
      }
    };
    const stopScroll = onPageScroll(scroll);
    window.addEventListener("pagehide", save);
    window.addEventListener("keydown", key);
    return () => {
      clearTimeout(timer);
      save();
      stopScroll();
      window.removeEventListener("pagehide", save);
      window.removeEventListener("keydown", key);
    };
  }, []);
  return null;
}
