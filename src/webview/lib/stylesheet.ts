/** How many other addresses to try before the page starts without its styles. */
const RETRIES = 3;

function isEmpty(link: HTMLLinkElement) {
  try {
    return link.sheet === null || link.sheet.cssRules.length === 0;
  } catch {
    // Rules the page may not read are there all the same.
    return false;
  }
}

/**
 * Resolves once the page has its stylesheet, loading it again if it came empty. VS Code caches
 * the page's files beyond the session, and closing the graph while it first loads can leave an
 * empty copy there, which every later page gets. The cache tells addresses apart by their query,
 * so another query gets the file itself. `extension/reload-bundle.ts` does the same for the
 * script.
 */
export async function ensureStylesheet(): Promise<void> {
  let link = document.querySelector<HTMLLinkElement>('link[rel="stylesheet"]');
  if (link === null) {
    return;
  }
  const address = link.href;
  for (let attempt = 1; attempt <= RETRIES && isEmpty(link); attempt++) {
    const next = document.createElement("link");
    next.rel = "stylesheet";
    next.href = `${address}?reload=${attempt}`;
    const settled = new Promise((resolve) => {
      next.addEventListener("load", resolve);
      next.addEventListener("error", resolve);
    });
    link.replaceWith(next);
    // eslint-disable-next-line no-await-in-loop -- Each address is tried only if the last failed.
    await settled;
    link = next;
  }
}
