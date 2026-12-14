import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

/** How many paths one `git ls-files` is asked about, which keeps its command line short. */
const CHUNK = 100;

/** `values` in runs of at most `size`. */
function chunks<T>(values: T[], size: number) {
  const runs: T[][] = [];
  for (let at = 0; at < values.length; at += size) {
    runs.push(values.slice(at, at + size));
  }
  return runs;
}

/**
 * Visit each parent before its children. An untracked symlink can point at a directory
 * containing the entire target path, but the link itself would be replaced. Cache shared
 * parents so that a whole new subtree needs only one lookup when its root is absent.
 */
function checkPath(root: string) {
  const lookup = (file: string) =>
    lstat(path.join(root, file)).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        return null;
      }
      throw error;
    });
  const parents = new Map<string, ReturnType<typeof lookup>>();
  return async (file: string) => {
    let candidate = "";
    for (const part of file.split("/")) {
      candidate = candidate ? candidate + "/" + part : part;
      const request = parents.get(candidate) ?? lookup(candidate);
      if (candidate !== file) {
        parents.set(candidate, request);
      }
      // Never descend through a link, even to see whether a child exists.
      // eslint-disable-next-line no-await-in-loop
      const found = await request;
      if (found === null) {
        return null;
      }
      if (candidate === file || !found.isDirectory()) {
        return candidate;
      }
    }
    return null;
  };
}

/**
 * lstat can find Notes.txt under the name notes.txt, but Git's literal pathspec needs the
 * spelling on disk. Check only paths that exist and share each parent's listing across them.
 * An alias we cannot identify uniquely is an obstruction, never permission to overwrite.
 */
function onDisk(root: string) {
  const listings = new Map<string, Promise<Set<string>>>();
  return async (file: string) => {
    let folder = root;
    const parts: string[] = [];
    for (const part of file.split("/")) {
      let listing = listings.get(folder);
      if (listing === undefined) {
        listing = readdir(folder).then((names) => new Set(names));
        listings.set(folder, listing);
      }
      // The next folder depends on this component's actual spelling.
      // eslint-disable-next-line no-await-in-loop
      const names = await listing;
      let name = part;
      if (!names.has(part)) {
        const folded = part.normalize().toLowerCase();
        const matches = [...names].filter((item) => item.normalize().toLowerCase() === folded);
        if (matches.length !== 1) {
          return null;
        }
        name = matches[0]!;
      }
      parts.push(name);
      folder = path.join(folder, name);
    }
    return parts.join("/");
  };
}

/**
 * The untracked files, ignored ones included, that writing `target`'s files into the work tree
 * would replace: at most `limit` of them, as paths from the repository's root. A hard reset
 * writes over such files without a word, and since no commit or stash ever held them, nothing
 * could bring them back.
 *
 * Git lists obstructions to the current index directly. Paths that are new in the target
 * need a separate check, since the index cannot tell what will be written there.
 */
export async function untrackedInTheWay(
  git: SimpleGit,
  target: string,
  limit = 20,
  operation: "replace" | "merge" = "replace"
) {
  const [diff, killed] = await Promise.all([
    git.raw(["diff", "--cached", "--raw", "--no-renames", "--diff-filter=DT", "-z", target, "--"]),
    git.raw(["ls-files", "--killed", "--directory", "--no-empty-directory", "-z"])
  ]);
  const fields = diff.split("\0");
  let written: string[] = [];
  for (let index = 0; index + 1 < fields.length; index += 2) {
    // A submodule is a folder Git leaves alone, whatever it holds.
    if (!fields[index]!.startsWith(":160000 ")) {
      written.push(fields[index + 1]!);
    }
  }
  if (operation === "merge" && written.length > 0) {
    // If our branch removed a file and the other side never changed it, the merge
    // respects the deletion. A private copy there is safe. Without a unique merge
    // base, or on older Git, keep checking the whole incoming tree.
    const changes = await git
      .raw([
        "diff",
        "--merge-base",
        "--name-only",
        "--no-renames",
        "--diff-filter=AMT",
        "-z",
        "HEAD",
        target,
        "--"
      ])
      .catch(() => null);
    if (changes !== null) {
      const incoming = new Set(changes.split("\0"));
      written = written.filter((file) => incoming.has(file));
    }
  }
  // A file still in the index can have been replaced on disk by a directory of untracked
  // files, or an untracked file can block an indexed directory. --killed also sees paths
  // marked assume-unchanged. Check whether the reset's target still needs that location.
  const obstacles = killed.split("\0").filter(Boolean);
  for (const run of chunks(obstacles, CHUNK)) {
    const names = run.map((file) => ":(literal)" + file.replace(/\/$/, ""));
    // eslint-disable-next-line no-await-in-loop
    const entries = await git.raw(["ls-tree", "-z", target, "--", ...names]);
    const directories = new Set(
      run.filter((file) => file.endsWith("/")).map((file) => file.slice(0, -1))
    );
    for (const entry of entries.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const file = entry.slice(tab + 1);
      if (!entry.startsWith("160000 ") && !(entry.startsWith("040000 ") && directories.has(file))) {
        written.push(file);
      }
    }
  }
  if (written.length === 0) {
    return [];
  }
  const root = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const standsAt = checkPath(root);
  const standing = new Set<string>();
  for (const run of chunks(written, CHUNK)) {
    // eslint-disable-next-line no-await-in-loop
    for (const found of await Promise.all(run.map(standsAt))) {
      if (found !== null) {
        standing.add(found);
      }
    }
  }
  // A case-only rename of a tracked file is safe. Ask Git about the names on disk,
  // including all the untracked contents of a directory that would become a file.
  const spelling = onDisk(root);
  const inTheWay: string[] = [];
  for (const run of chunks([...standing], CHUNK)) {
    if (inTheWay.length >= limit) {
      break;
    }
    // eslint-disable-next-line no-await-in-loop
    const names = await Promise.all(run.map(spelling));
    const literal: string[] = [];
    names.forEach((name, at) => {
      if (name === null) {
        inTheWay.push(run[at]!);
      } else {
        literal.push(":(literal)" + name);
      }
    });
    if (literal.length > 0) {
      // eslint-disable-next-line no-await-in-loop
      const listed = await git.raw(["ls-files", "--others", "-z", "--", ...literal]);
      inTheWay.push(...listed.split("\0").filter(Boolean).slice(0, limit));
    }
  }
  return inTheWay.slice(0, limit);
}

/** Refuse before moving a ref if a target tree could cover local files. */
export async function protectUntrackedFiles(
  git: SimpleGit,
  targets: string[],
  operation: "replace" | "merge" = "replace"
) {
  for (const target of new Set(targets)) {
    // Check one tree at a time, stopping at the first obstruction.
    // eslint-disable-next-line no-await-in-loop
    const files = await untrackedInTheWay(git, target, 5, operation);
    if (files.length > 0) {
      throw new Error(
        l10n.t(
          "These files could be overwritten. Commit or stash untracked files and move ignored files first. {0}",
          files.join(", ")
        )
      );
    }
  }
}
