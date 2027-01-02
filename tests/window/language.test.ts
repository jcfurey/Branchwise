import { readdirSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import { chooseLanguage } from "@/window/language";

const folder = path.resolve("l10n");
const choose = (header: string) => {
  const { language, bundle } = chooseLanguage(header, folder);
  return [language, bundle === null ? null : path.basename(bundle)];
};

it("takes the first language there is a translation for", () => {
  expect(choose("de-AT,de;q=0.9,en;q=0.8")).toEqual(["de-AT", "bundle.l10n.de.json"]);
  expect(choose("sv, fr;q=0.5, es;q=0.7")).toEqual(["es", "bundle.l10n.es.json"]);
  expect(choose("pt-BR")).toEqual(["pt-BR", "bundle.l10n.pt-br.json"]);
});

it("keeps English where that is wanted more, or nothing else is there", () => {
  expect(choose("en-GB,en;q=0.9,de;q=0.8")).toEqual(["en-GB", null]);
  expect(choose("de;q=0, sv")).toEqual(["en", null]);
  expect(choose("")).toEqual(["en", null]);
});

it("tells the two written forms of Chinese apart", () => {
  for (const tag of ["zh-TW", "zh-Hant", "zh-Hant-HK", "zh-HK"]) {
    expect(choose(tag), tag).toEqual([tag, "bundle.l10n.zh-tw.json"]);
  }
  for (const tag of ["zh", "zh-CN", "zh-Hans-SG"]) {
    expect(choose(tag), tag).toEqual([tag, "bundle.l10n.zh-cn.json"]);
  }
});

it("looks for nothing that is not a language", () => {
  expect(choose("../../package, *, x\u0000y, de/../fr")).toEqual(["en", null]);
});

it("finds every translation there is", () => {
  const names = readdirSync(folder).flatMap(
    (name) => /^bundle\.l10n\.(.+)\.json$/.exec(name)?.[1] ?? []
  );
  expect(names.length).toBeGreaterThan(15);
  for (const name of names) {
    expect(choose(name), name).toEqual([name, `bundle.l10n.${name}.json`]);
  }
});
