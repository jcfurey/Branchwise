import type { GitClient } from "@/backend/gitClient";
import { readGitBytes } from "@/backend/utils/runGit";

const HEADER = Buffer.from("diff --git ");
const NEXT_HEADER = Buffer.from("\ndiff --git ");

/**
 * The patch of each of `entries` that is changed in place, which is status `M`. One command
 * prints them all, since one for each file takes seconds for a commit of a few hundred files:
 * `command` compares the same two sides as the listing the entries are from, so Git prints the
 * files in the same order. There is no context, so that changes on neighbouring lines stay
 * separate hunks, and the options keep the user's diff settings out of the form.
 */
export async function loadFilePatches<Entry extends { status: string }>(
  git: GitClient,
  entries: Entry[],
  command: string[],
  sides: string[] = []
): Promise<Map<Entry, Buffer>> {
  const changed = entries.filter((entry) => entry.status === "M");
  if (changed.length === 0) {
    return new Map();
  }
  const output = await readGitBytes(git, [
    ...command,
    "--patch",
    "-U0",
    "--inter-hunk-context=0",
    "--diff-filter=M",
    "--no-renames",
    "--no-ext-diff",
    "--no-textconv",
    // As a log or a diff of its own, a submodule would have no header line to find it by.
    "--submodule=short",
    "--ignore-submodules=none",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    ...sides,
    "--"
  ]);
  // No line of a patch but its first begins like this: every line of a file has a mark before
  // it, and Git quotes a name that holds a line break.
  const starts = output.subarray(0, HEADER.length).equals(HEADER) ? [0] : [];
  for (let at = output.indexOf(NEXT_HEADER); at !== -1; at = output.indexOf(NEXT_HEADER, at + 1)) {
    starts.push(at + 1);
  }
  if (starts.length !== changed.length) {
    throw new Error("Unexpected patch output");
  }
  return new Map(
    changed.map((entry, index) => [entry, output.subarray(starts[index], starts[index + 1])])
  );
}
