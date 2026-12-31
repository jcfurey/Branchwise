import type { RebasePlan } from "@/backend/types";

/** A commit's subject as Git reads it: the lines before the first blank one, on one line. */
export function subjectOf(message: string) {
  const lines = message.split("\n").map((line) => line.trimEnd());
  const start = lines.findIndex(Boolean);
  const end = lines.indexOf("", start);
  return start === -1 ? "" : lines.slice(start, end === -1 ? undefined : end).join(" ");
}

/** Arrange the same explicit plan the editor displays; ambiguous targets stay picked. */
export function autosquashPlan(plan: RebasePlan, originalEntries = plan.entries): RebasePlan {
  const originalSubjects = new Map(
    originalEntries.map((entry) => [entry.hash, subjectOf(entry.message)])
  );
  const entries: RebasePlan["entries"] = [];
  const targets = new Map<string, string>();
  const named = (title: string) => {
    const exact = entries.filter(
      (item) => item.hash.startsWith(title) || originalSubjects.get(item.hash) === title
    );
    return exact.length > 0
      ? exact
      : entries.filter((item) => originalSubjects.get(item.hash)?.startsWith(title));
  };
  for (const original of plan.entries) {
    const entry = { ...original };
    const match = /^(fixup|squash)! (.+)$/.exec(subjectOf(entry.message));
    if (match && entry.action === "pick") {
      const title = match[2]!;
      const firstLine = entry.message.trimStart().split("\n")[0]!;
      const candidates =
        [
          title,
          // The fixup of a fixup that is no longer there belongs to the commit that one fixed.
          title.replace(/^(?:(?:fixup|squash|amend)! +)+/, ""),
          // Text right below the first line belongs to the subject, but not to the title it names.
          firstLine.slice(match[1]!.length + 2).trim()
        ]
          .filter(Boolean)
          .map(named)
          .find((found) => found.length > 0) ?? [];
      if (candidates.length === 1) {
        const target = targets.get(candidates[0]!.hash) ?? candidates[0]!.hash;
        entry.action = match[1] === "fixup" ? "fixup" : "squash";
        targets.set(entry.hash, target);
        let index = entries.findIndex((item) => item.hash === target) + 1;
        while (index < entries.length && targets.get(entries[index]!.hash) === target) {
          index++;
        }
        entries.splice(index, 0, entry);
        continue;
      }
    }
    entries.push(entry);
  }
  return { ...plan, entries };
}
