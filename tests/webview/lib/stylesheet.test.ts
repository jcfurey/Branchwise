// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { ensureStylesheet } from "@/webview/lib/stylesheet";

const ADDRESS = "https://file+.vscode-resource.example/out/web.min.css";

/** The addresses that load with rules; every other one loads empty. */
let complete: Set<string>;
/** Addresses whose request fails, so that the link has no sheet at all. */
let failing: Set<string>;

const links = () => [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')];

beforeEach(() => {
  complete = new Set();
  failing = new Set();
  document.head.innerHTML = `<link rel="stylesheet" href="${ADDRESS}">`;
  // jsdom loads no stylesheet here, so the test says what each address gives.
  vi.spyOn(HTMLLinkElement.prototype, "sheet", "get").mockImplementation(function (
    this: HTMLLinkElement
  ) {
    return failing.has(this.href)
      ? null
      : ({ cssRules: { length: complete.has(this.href) ? 57 : 0 } } as CSSStyleSheet);
  });
  const observer = new MutationObserver((records) => {
    for (const added of records.flatMap((record) => [...record.addedNodes])) {
      added.dispatchEvent(
        new Event(failing.has((added as HTMLLinkElement).href) ? "error" : "load")
      );
    }
  });
  observer.observe(document.head, { childList: true });
  return () => observer.disconnect();
});
afterEach(() => vi.restoreAllMocks());

it("leaves a stylesheet with rules alone", async () => {
  complete.add(ADDRESS);
  const [link] = links();
  await ensureStylesheet();
  expect(links()).toEqual([link]);
});

it("replaces an empty stylesheet with one from an address the cache has not seen", async () => {
  complete.add(`${ADDRESS}?reload=1`);
  await ensureStylesheet();
  expect(links().map(({ href }) => href)).toEqual([`${ADDRESS}?reload=1`]);
});

it("keeps trying when the next copy is empty or fails too, then gives up", async () => {
  complete.add(`${ADDRESS}?reload=3`);
  failing.add(ADDRESS).add(`${ADDRESS}?reload=2`);
  await ensureStylesheet();
  expect(links().map(({ href }) => href)).toEqual([`${ADDRESS}?reload=3`]);

  complete.clear();
  document.head.innerHTML = `<link rel="stylesheet" href="${ADDRESS}">`;
  await ensureStylesheet();
  expect(links().map(({ href }) => href)).toEqual([`${ADDRESS}?reload=3`]);
});

it("takes a stylesheet whose rules it may not read as loaded", async () => {
  vi.spyOn(HTMLLinkElement.prototype, "sheet", "get").mockReturnValue({
    get cssRules(): CSSRuleList {
      throw new DOMException("Not allowed", "SecurityError");
    }
  } as CSSStyleSheet);
  await ensureStylesheet();
  expect(links().map(({ href }) => href)).toEqual([ADDRESS]);
});

it("does nothing on a page without a stylesheet", async () => {
  document.head.innerHTML = "";
  await expect(ensureStylesheet()).resolves.toBeUndefined();
});
