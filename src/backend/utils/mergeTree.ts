import path from "node:path";

import { gitEnvironment } from "@/backend/utils/gitProcess";

/** A full SHA-1 or SHA-256 object ID. */
const OBJECT_ID = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

/**
 * The start of a command that merges in memory, for `parseMergeTree` to read. Git exits with 0
 * for a clean merge and with 1 for one that conflicts.
 */
export const MERGE_TREE = ["merge-tree", "--write-tree", "--name-only", "--messages", "-z"];

/**
 * What `MERGE_TREE` prints: the ID of the merged tree, or `null` when Git printed none, as for
 * some arguments it cannot use, and what is in conflict. Some conflicts leave no file for the
 * user to resolve, such as a folder one side moved to two places while the other added a file to
 * it. Those are named after the path in Git's message instead.
 */
export function parseMergeTree(stdout: string): { tree: string | null; files: string[] } {
  // The tree and each conflicted path, then an empty field, then the messages. Each message is a
  // number of paths, those paths, a type that Git never translates, and a text.
  const fields = stdout.split("\0");
  const tree = fields[0]!;
  if (!OBJECT_ID.test(tree)) {
    return { tree: null, files: [] };
  }
  const end = fields.indexOf("", 1);
  const files = new Set(fields.slice(1, end));
  if (files.size === 0) {
    let at = end + 1;
    while (at < fields.length - 1) {
      const type = at + 1 + Number(fields[at]);
      if (fields[type]?.startsWith("CONFLICT") === true) {
        fields.slice(at + 1, type).forEach((name) => files.add(name));
      }
      at = type + 2;
    }
  }
  return { tree, files: [...files] };
}

/**
 * The environment in which Git writes every new object to the folder `scratch`, while it still
 * reads those in `objects`, the repository's object folder.
 */
export function scratchObjectsEnv(scratch: string, objects: string): NodeJS.ProcessEnv {
  // Git splits the list at each delimiter, unless the entry stands in double quotes.
  const entry =
    objects.includes(path.delimiter) || objects.startsWith('"')
      ? `"${objects.replace(/["\\]/g, "\\$&")}"`
      : objects;
  return {
    ...gitEnvironment(),
    GIT_OBJECT_DIRECTORY: scratch,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: [entry, process.env["GIT_ALTERNATE_OBJECT_DIRECTORIES"]]
      .filter(Boolean)
      .join(path.delimiter)
  };
}
