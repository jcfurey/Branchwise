import { afterEach, expect, it } from "vitest";

import { hostFeatures, offered } from "@/webview/lib/host-features";

const entry = (title: string, looks = false) => ({ title, onClick() {}, looks });
const titles = (entries: ReturnType<typeof offered>) =>
  entries.map((item) => (item === null ? "-" : item.title));
const menu = [
  entry("Push"),
  null,
  entry("Copy", true),
  entry("Reset"),
  null,
  entry("Merge"),
  null,
  entry("Show", true),
  null,
  entry("Delete")
];

afterEach(() => {
  hostFeatures.value = { actions: true, editorViews: true };
});

it("offers a whole menu where the page may act", () => {
  expect(offered(menu)).toBe(menu);
});

it("keeps what only looks, with dividers only between entries", () => {
  hostFeatures.value = { actions: false, editorViews: false };
  expect(titles(offered(menu))).toEqual(["Copy", "-", "Show"]);
  expect(offered([entry("Push"), null, entry("Reset")])).toEqual([]);
});
