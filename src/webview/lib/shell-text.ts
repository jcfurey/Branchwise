/**
 * Strings that the HTML shell carries on `<html>`, for the moments before the page has
 * `window.l10n`: while it loads, when it cannot start, when the extension does not answer, and, in
 * a browser window, when the program serving it has gone.
 */
export function shellText(name: "loading" | "initFailed" | "rpcTimeout" | "hostGone"): string {
  return document.documentElement.dataset[name] ?? "";
}
