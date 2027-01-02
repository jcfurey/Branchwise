import type { RebaseEntry } from "@/backend/types";

/**
 * The commits of a plan that end up as one commit with a message to edit: a Pick or Reword
 * followed by Squash and Fixup entries, at least one of them Squash. Drop entries leave the todo
 * list, so a commit squashes into the retained commit before it even with a Drop in between. A
 * run of Fixups alone keeps the first message, so Git asks for none and neither does the editor.
 */
export function squashGroups(entries: RebaseEntry[]) {
  const groups: RebaseEntry[][] = [];
  let current: RebaseEntry[] | undefined;
  for (const entry of entries) {
    if (entry.action === "pick" || entry.action === "reword") {
      current = [entry];
      groups.push(current);
    } else if (entry.action !== "drop") {
      current?.push(entry);
    }
  }
  return groups.filter((group) => group.some((entry) => entry.action === "squash"));
}

/**
 * What Git keeps of a Squash commit's message: all of it, but for the subject of a commit made to
 * be folded, such as `squash! Fix the parser`. A subject is everything up to a blank line.
 */
function squashedPart(message: string) {
  if (!/^(?:squash|fixup|amend)!/.test(message)) {
    return message;
  }
  const blank = /\n(?:[^\S\n]*\n)+/.exec(message);
  return blank === null ? "" : message.slice(blank.index + blank[0].length);
}

/**
 * The message Git offers for `group` without its comment lines: the first commit's message (as
 * reworded, for Reword) and what it keeps of each Squash commit's, with a blank line between
 * them. Fixup messages are left out, as Git leaves them.
 */
export function combinedMessage(group: RebaseEntry[]) {
  const [first, ...rest] = group;
  const squashed = rest
    .filter((entry) => entry.action === "squash")
    .map((entry) => squashedPart(entry.message));
  return [first!.message, ...squashed.filter(Boolean)].join("\n\n");
}
