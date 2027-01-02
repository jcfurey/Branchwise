import path from "node:path";

import type { GitClient } from "@/backend/gitClient";
import type { ChangedFile, FilePatch, PatchHunk } from "@/backend/utils/filePatches";
import { gitEnvironment } from "@/backend/utils/gitProcess";
import { runGit, runGitWithInput } from "@/backend/utils/runGit";

const NEWLINE = Buffer.from("\n");

/** What goes into the next tree: some hunks of a file, or a file whole. */
export type IndexChange<Hunk extends PatchHunk> =
  | { file: FilePatch<Hunk>; hunks: ReadonlySet<Hunk> }
  | { whole: ChangedFile };

/**
 * A patch of `file`'s hunks in `chosen`, against its version that already has those in
 * `applied`. Each hunk keeps its lines; only its line numbers move, by what the hunks before it
 * in that version add or remove.
 */
function patchOf<Hunk extends PatchHunk>(
  file: FilePatch<Hunk>,
  chosen: ReadonlySet<Hunk>,
  applied: ReadonlySet<Hunk>
) {
  // The `index` line names the blobs before and after every hunk, not these.
  const lines = file.header.filter((line) => !line.toString("latin1").startsWith("index "));
  let shiftOld = 0;
  let shiftNew = 0;
  for (const hunk of file.hunks) {
    const delta = hunk.newLines - hunk.oldLines;
    if (chosen.has(hunk)) {
      // A side without lines names the line before the change, as in any unified diff.
      const before = hunk.oldLines > 0 ? hunk.oldStart - 1 : hunk.oldStart;
      const oldStart = before + shiftOld + (hunk.oldLines > 0 ? 1 : 0);
      const newStart = before + shiftNew + (hunk.newLines > 0 ? 1 : 0);
      lines.push(
        Buffer.from(`@@ -${oldStart},${hunk.oldLines} +${newStart},${hunk.newLines} @@`),
        ...hunk.body
      );
      shiftNew += delta;
    } else if (applied.has(hunk)) {
      shiftOld += delta;
      shiftNew += delta;
    }
  }
  return lines.flatMap((line) => [line, NEWLINE]);
}

/** The `update-index --index-info` records that make a file what its change made it. */
function wholeRecords(entry: ChangedFile) {
  // Mode 0 removes a path; the ID beside it only has to be well formed.
  const zero = "0".repeat(entry.dstBlob.length);
  const records = entry.status === "R" ? [`0 ${zero}\t${entry.from}\0`] : [];
  records.push(
    entry.dstMode === "000000"
      ? `0 ${zero}\t${entry.path}\0`
      : `${entry.dstMode} ${entry.dstBlob}\t${entry.path}\0`
  );
  return records;
}

/**
 * An index of its own in `directory`, starting as `tree` or empty, in which trees are built one
 * on the other without touching the work tree or the real index.
 */
export async function createPrivateIndex<Hunk extends PatchHunk>(
  git: GitClient,
  directory: string,
  tree: string | null
) {
  const env = { ...gitEnvironment(), GIT_INDEX_FILE: path.join(directory, "index") };
  const applied = new Set<Hunk>();
  await runGit(git, ["read-tree", tree ?? "--empty"], { env });
  return {
    /** Put `changes` on top of what the index holds, and return the tree it then is. */
    async add(changes: ReadonlyArray<IndexChange<Hunk>>) {
      const records = changes.flatMap((change) =>
        "whole" in change ? wholeRecords(change.whole) : []
      );
      const patches = changes.flatMap((change) =>
        "whole" in change || change.hunks.size === 0
          ? []
          : patchOf(change.file, change.hunks, applied)
      );
      if (records.length > 0) {
        const input = Buffer.from(records.join(""));
        await runGitWithInput(git, ["update-index", "-z", "--index-info"], input, env);
      }
      if (patches.length > 0) {
        const apply = ["apply", "--cached", "--unidiff-zero", "--whitespace=nowarn", "-"];
        await runGitWithInput(
          git,
          // The lines must match to the byte, whatever the user's own setting.
          ["-c", "apply.ignoreWhitespace=no", ...apply],
          Buffer.concat(patches),
          env
        );
      }
      for (const change of changes) {
        if ("file" in change) {
          change.hunks.forEach((hunk) => applied.add(hunk));
        }
      }
      return (await runGit(git, ["write-tree"], { env })).trim();
    }
  };
}

/**
 * The options that sign a commit made with `commit-tree`, which does not sign by itself, when the
 * settings say that commits are signed.
 */
export async function signingOptions(git: GitClient) {
  const sign = await git.raw(["config", "--type=bool", "--get", "commit.gpgSign"]);
  return sign.trim() === "true" ? ["-S"] : [];
}
