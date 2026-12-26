/**
 * Runs right after the page's bundle, and loads the bundle again if it did not run; the bundle
 * fills `#app` as it does. VS Code caches the page's files beyond the session, and closing the
 * graph while it first loads can leave an empty copy there, which every later page gets, blank.
 * The cache tells addresses apart by their query, so another query gets the file itself.
 * `webview/lib/stylesheet.ts` does the same for the stylesheet.
 */
export const RELOAD_BUNDLE = `(() => {
      const address = document.currentScript.previousElementSibling.src;
      const check = (attempt) => {
        if (attempt > 3 || document.getElementById("app").hasChildNodes()) return;
        const script = document.createElement("script");
        script.src = address + "?reload=" + attempt;
        script.onload = script.onerror = () => check(attempt + 1);
        document.body.append(script);
      };
      check(1);
    })();`;
