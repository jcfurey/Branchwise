import { existsSync } from "node:fs";
import path from "node:path";

/** The language tags of an `Accept-Language` header, the most wanted first. */
function wanted(header: string): string[] {
  return header
    .split(",")
    .map((entry) => {
      const [tag = "", ...parameters] = entry.split(";").map((part) => part.trim());
      const quality = parameters.find((parameter) => parameter.startsWith("q="));
      return { tag, quality: quality === undefined ? 1 : Number(quality.slice(2)) };
    })
    .filter(({ tag, quality }) => /^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{1,8})*$/.test(tag) && quality > 0)
    .toSorted((a, b) => b.quality - a.quality)
    .map(({ tag }) => tag);
}

/** Chinese is translated by script, which its regions imply. */
function bundleNames(tag: string): string[] {
  const name = tag.toLowerCase();
  const [base = "", ...rest] = name.split("-");
  if (base !== "zh") {
    return [name, base];
  }
  return rest.some((part) => ["tw", "hk", "mo", "hant"].includes(part)) ? ["zh-tw"] : ["zh-cn"];
}

/**
 * The first language of `header`, as a browser sends it, that Branchwise is translated into, with
 * the file of its translations in `folder`, or null for English. Dates follow the same choice.
 */
export function chooseLanguage(
  header: string,
  folder: string
): { language: string; bundle: string | null } {
  for (const tag of wanted(header)) {
    if (/^en\b/i.test(tag)) {
      return { language: tag, bundle: null };
    }
    for (const name of bundleNames(tag)) {
      const bundle = path.join(folder, `bundle.l10n.${name}.json`);
      if (existsSync(bundle)) {
        return { language: tag, bundle };
      }
    }
  }
  return { language: "en", bundle: null };
}
