import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { THEME, THEME_COLOURS } from "@/window/theme";

/** The text of every source file of the page. */
const source = readdirSync("src/webview", { recursive: true, encoding: "utf8" })
  .filter((name) => /\.(?:css|tsx?)$/.test(name))
  .map((name) => readFileSync(path.join("src/webview", name), "utf8"))
  .join("\n");

it("has every colour the page asks for, in light and dark", () => {
  const given = new Set(THEME.match(/--vscode-[\w-]+(?=:)/g));
  // One that the page can do without names what to use instead, after a comma.
  const asked = new Set(source.match(/--vscode-[\w-]*\w(?!\s*,|[\w-])/g));
  expect(asked.size).toBeGreaterThan(25);
  expect([...asked].filter((name) => !given.has(name))).toEqual([]);
  expect(Object.keys(THEME_COLOURS.dark)).toEqual(Object.keys(THEME_COLOURS.light));
});

/** Relative luminance, as WCAG defines it, of a colour without transparency. */
function luminance(colour: string) {
  const [r, g, b] = [1, 3, 5]
    .map((at) => Number.parseInt(colour.slice(at, at + 2), 16) / 255)
    .map((part) => (part <= 0.040_45 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

describe.each(Object.entries(THEME_COLOURS))("the %s colours", (_name, colours) => {
  const text = [
    ["editor-foreground", "editor-background"],
    ["foreground", "editor-background"],
    ["descriptionForeground", "editor-background"],
    ["descriptionForeground", "list-hoverBackground"],
    ["textLink-foreground", "editor-background"],
    ["errorForeground", "editor-background"],
    ["editorWarning-foreground", "editor-background"],
    ["gitDecoration-addedResourceForeground", "editor-background"],
    ["gitDecoration-modifiedResourceForeground", "editor-background"],
    ["gitDecoration-deletedResourceForeground", "editor-background"],
    ["gitDecoration-conflictingResourceForeground", "editor-background"],
    ["button-foreground", "button-background"],
    ["button-foreground", "button-hoverBackground"],
    ["dropdown-foreground", "dropdown-background"],
    ["input-foreground", "input-background"],
    ["menu-foreground", "menu-background"],
    ["menu-selectionForeground", "menu-selectionBackground"],
    ["list-activeSelectionForeground", "list-activeSelectionBackground"],
    ["editorHoverWidget-foreground", "editorHoverWidget-background"]
  ] as const;
  it.each(text)("can be read: %s on %s", (front, back) => {
    const [light, dark] = [luminance(colours[front]!), luminance(colours[back]!)].toSorted(
      (a, b) => b - a
    );
    expect((light! + 0.05) / (dark! + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});
