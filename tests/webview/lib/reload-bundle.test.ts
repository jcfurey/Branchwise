// @vitest-environment jsdom
import { beforeEach, expect, it } from "vitest";

import { RELOAD_BUNDLE } from "@/extension/reload-bundle";

const ADDRESS = "https://file+.vscode-resource.example/out/web.min.js";

/** The queries of the bundle's addresses on the page, the first being the page's own. */
const queries = () =>
  [...document.querySelectorAll<HTMLScriptElement>("script[src]")].map(
    ({ src }) => new URL(src).search
  );

/** Report how the newest copy of the bundle loaded. jsdom fetches none, so none ever runs. */
const settle = (type: "load" | "error") =>
  [...document.querySelectorAll("script[src]")].at(-1)!.dispatchEvent(new Event(type));

/** Run the check right after the bundle, as the page's HTML does. */
function check(appContent = "") {
  document.getElementById("app")!.textContent = appContent;
  const script = document.createElement("script");
  script.textContent = RELOAD_BUNDLE;
  document.body.append(script);
}

beforeEach(() => {
  document.body.innerHTML = `<div id="app"></div><script src="${ADDRESS}"></script>`;
});

it("loads a bundle that did not run again, from other addresses until one runs", () => {
  check();
  expect(queries()).toEqual(["", "?reload=1"]);
  settle("load");
  expect(queries()).toEqual(["", "?reload=1", "?reload=2"]);
  document.getElementById("app")!.textContent = "The bundle ran";
  settle("load");
  expect(queries()).toEqual(["", "?reload=1", "?reload=2"]);
});

it("gives up after three more addresses", () => {
  check();
  for (let attempt = 0; attempt < 5; attempt++) {
    settle("error");
  }
  expect(queries()).toEqual(["", "?reload=1", "?reload=2", "?reload=3"]);
});

it("leaves a bundle that filled the page alone", () => {
  check("Loading");
  expect(queries()).toEqual([""]);
});
