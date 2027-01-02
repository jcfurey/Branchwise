import { batch } from "@preact/signals";
import type { ComponentChildren } from "preact";

import { captureFocus, restoreFocus } from "@/webview/lib/focus";
import { offered } from "@/webview/lib/host-features";
import { contextMenu, dialog, selectedRepo } from "@/webview/lib/stores";
import type { ContextMenuEntry, DialogBody, DialogInput, DialogValues } from "@/webview/types";

/** Last token handed to a dialog. The Dialog keys its panel by it, so each opening is fresh. */
let dialogCount = 0;

function showDialog(body: DialogBody) {
  // Remember the control in use before the dialog takes focus.
  captureFocus();
  batch(() => {
    contextMenu.value = null;
    dialog.value = { ...body, token: ++dialogCount };
  });
}

export function closeDialog(): void {
  dialog.value = null;
  restoreFocus();
}

export function openContentDialog(
  message: string,
  content: ComponentChildren,
  wide: boolean = false
): void {
  showDialog({ kind: "content", message, content, wide });
}

/**
 * Ask for values, or for a yes or no when `inputs` is empty. The answer is dropped, and the
 * dialog closed, when another repository was selected in the meantime.
 */
export function openFormDialog<const T extends ReadonlyArray<DialogInput>>(options: {
  message: ComponentChildren;
  inputs: T;
  action: string;
  source: string | null;
  onSubmit: (values: DialogValues<T>) => void;
  destructive?: boolean;
}): void {
  const repo = selectedRepo.value;
  const { onSubmit } = options;
  showDialog({
    kind: "form",
    message: options.message,
    inputs: [...options.inputs],
    action: options.action,
    destructive: options.destructive ?? false,
    onSubmit: (values) => {
      if (selectedRepo.value !== repo) {
        closeDialog();
        return;
      }
      onSubmit(values as unknown as DialogValues<T>);
    },
    source: options.source
  });
}

export function openErrorDialog(message: string, reason: string | null = null): void {
  showDialog({ kind: "error", message, reason });
}

export function openRunningDialog(
  message: string,
  context?: { detail: string; started: number; onCancel?: () => void } | undefined
): void {
  showDialog({ kind: "running", message, ...context });
}

/**
 * Open a menu for the element that handled `event`. A menu opened from the keyboard hangs
 * below that element; one opened with the pointer appears at the pointer.
 */
export function openContextMenu(
  event: MouseEvent,
  source: string,
  entries: Array<ContextMenuEntry>
): void {
  event.preventDefault();
  event.stopPropagation();
  const shown = offered(entries);
  if (shown.length === 0) {
    return;
  }
  captureFocus(event.target);

  // Enter or Space clicks with a count of 0; the menu key reports the viewport origin.
  const fromKeyboard =
    event.type === "click" ? event.detail === 0 : event.clientX === 0 && event.clientY === 0;
  const owner = event.currentTarget;
  let x = event.clientX;
  let y = event.clientY;
  if (fromKeyboard && owner instanceof Element) {
    const box = owner.getBoundingClientRect();
    x = box.left;
    y = box.bottom;
  }
  contextMenu.value = { x, y, entries: shown, source };
}

export function closeContextMenu(): void {
  contextMenu.value = null;
  restoreFocus();
}
