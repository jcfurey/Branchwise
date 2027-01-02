import type { GitClient } from "@/backend/gitClient";
import { readGitBytes } from "@/backend/utils/runGit";

/** A changed file as `--raw` lists it. */
export type ChangedFile = {
  /** One letter; a rename's or copy's score is left out. */
  status: string;
  srcMode: string;
  dstMode: string;
  srcBlob: string;
  dstBlob: string;
  /** The path before a rename or copy; the same as `path` otherwise. */
  from: string;
  path: string;
};

/** Where a hunk's lines are in the file before and after it. */
export type HunkRange = {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
};
/** A hunk with its exact lines, each without its newline, as a patch of it needs them. */
export type PatchHunk = HunkRange & { body: Buffer[] };
/** A file's patch: the lines before its first hunk, and its hunks in order. */
export type FilePatch<Hunk extends PatchHunk = PatchHunk> = { header: Buffer[]; hunks: Hunk[] };

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;
const REGULAR_FILE = new Set(["100644", "100755"]);
const HEADER = Buffer.from("diff --git ");
const NEXT_HEADER = Buffer.from("\ndiff --git ");

/** The files that the output `raw` of a diff with `--raw -z --no-abbrev` lists. */
export function parseRawDiff(raw: string): ChangedFile[] {
  const fields = raw.split("\0");
  const files: ChangedFile[] = [];
  for (let index = 0; index < fields.length - 1;) {
    const [srcMode, dstMode, srcBlob, dstBlob, letters] = fields[index]!.slice(1).split(" ");
    const status = letters![0]!;
    const from = fields[index + 1]!;
    const moved = status === "R" || status === "C";
    files.push({
      status,
      srcMode: srcMode!,
      dstMode: dstMode!,
      srcBlob: srcBlob!,
      dstBlob: dstBlob!,
      from,
      path: moved ? fields[index + 2]! : from
    });
    index += moved ? 3 : 2;
  }
  return files;
}

/** Whether only the contents of a regular file changed, so that it can be taken hunk by hunk. */
export function changedInPlace({ status, srcMode, dstMode }: ChangedFile) {
  return status === "M" && srcMode === dstMode && REGULAR_FILE.has(dstMode);
}

/** Split `bytes` into lines without their newlines; a final newline ends the last line. */
function splitLines(bytes: Buffer): Buffer[] {
  const lines: Buffer[] = [];
  let start = 0;
  for (let end = bytes.indexOf(10); end !== -1; end = bytes.indexOf(10, start)) {
    lines.push(bytes.subarray(start, end));
    start = end + 1;
  }
  if (start < bytes.length) {
    lines.push(bytes.subarray(start));
  }
  return lines;
}

/** The header and the hunks of one file's patch, or null for a binary file. */
export function parseFilePatch(patch: Buffer): FilePatch | null {
  const header: Buffer[] = [];
  const hunks: PatchHunk[] = [];
  for (const line of splitLines(patch)) {
    const match = line[0] === 0x40 ? HUNK_HEADER.exec(line.toString("latin1")) : null;
    if (match) {
      hunks.push({
        oldStart: Number(match[1]),
        oldLines: match[2] === undefined ? 1 : Number(match[2]),
        newStart: Number(match[3]),
        newLines: match[4] === undefined ? 1 : Number(match[4]),
        body: []
      });
    } else if (hunks.length > 0) {
      hunks.at(-1)!.body.push(line);
    } else if (/^(Binary files |GIT binary patch)/.test(line.toString("latin1"))) {
      return null;
    } else {
      header.push(line);
    }
  }
  return { header, hunks };
}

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
