import { lstat, readdir } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";

import type { GitClient } from "@/backend/gitClient";
import { readGitWithInput } from "@/backend/utils/runGit";

/** How many paths one Git process is asked about, which keeps its command line short. */
export const CHUNK = 100;

/** `values` in runs of at most `size`. */
export function chunks<T>(values: T[], size: number) {
  const runs: T[][] = [];
  for (let at = 0; at < values.length; at += size) {
    runs.push(values.slice(at, at + size));
  }
  return runs;
}

/** Whether anything but folders is in `folder`, at any depth. */
export async function holdsFiles(folder: string) {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  return found.some((entry) => !entry.isDirectory());
}

/** The submodules among the entries that `git ls-files --stage -z` printed, by their paths. */
function submodulesAmong(entries: string) {
  return entries
    .split("\0")
    .filter((entry) => entry.startsWith("160000 "))
    .map((entry) => entry.slice(entry.indexOf("\t") + 1));
}

/** What stands where Git would write a file, as paths from the repository's root. */
type Standing = {
  path: string;
  folder: boolean;
  /** The folder of the submodule or nested clone that `path` is in, or is itself. */
  repository: string | null;
};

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
  const repositories = new Map<string, Promise<boolean>>();
  /** `.git` is a folder in a clone and a file in a submodule. */
  const holdsRepository = (folder: string) => {
    const request =
      repositories.get(folder) ?? lookup(folder + "/.git").then((found) => found !== null);
    repositories.set(folder, request);
    return request;
  };
  const standsAt = async (file: string): Promise<Standing | null> => {
    let candidate = "";
    let repository: string | null = null;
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
      const folder = found.isDirectory();
      // eslint-disable-next-line no-await-in-loop
      if (repository === null && folder && (await holdsRepository(candidate))) {
        repository = candidate;
      }
      if (candidate === file || !folder) {
        return { path: candidate, folder, repository };
      }
    }
    return null;
  };
  return { standsAt, holdsRepository };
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
  git: GitClient,
  target: string,
  limit = 20,
  operation: "hard" | "replace" | "merge" = "hard"
) {
  const [diff, paths] = await Promise.all([
    git.raw([
      "diff",
      "--cached",
      "--raw",
      "--no-renames",
      "--ignore-submodules=none",
      "--diff-filter=DT",
      "-z",
      target,
      "--"
    ]),
    // Git's own option to leave out empty folders also leaves out one whose files are all in
    // folders inside it. The files in each folder are listed below, which leaves out empty ones.
    git.raw([
      "ls-files",
      "--killed",
      "--directory",
      "-z",
      ...(operation === "hard" ? ["-t", "--stage"] : [])
    ])
  ]);
  const fields = diff.split("\0");
  let written: string[] = [];
  const submodules = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    written.push(fields[index + 1]!);
    if (fields[index]!.startsWith(":160000 ")) {
      submodules.add(fields[index + 1]!);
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
        "--ignore-submodules=none",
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
  // A file in place of an indexed submodule is neither killed nor untracked to Git, but a hard
  // reset replaces it without stashing it. Read the submodules in the same pass as the killed
  // paths. With -t, K marks the latter and H, S or M an indexed file, even if assume-unchanged.
  const indexed =
    operation === "hard"
      ? new Set(
          Array.from(
            paths.matchAll(/(?:^|\0)[HSM] 160000 [^\0\t]+\t([^\0]+)/g),
            (match) => match[1]!
          )
        )
      : undefined;
  // A file still in the index can have been replaced on disk by a directory of untracked
  // files, or an untracked file can block an indexed directory. Check whether the target
  // still needs that location.
  const obstacles =
    indexed === undefined
      ? paths.split("\0").filter(Boolean)
      : [...Array.from(paths.matchAll(/(?:^|\0)K ([^\0]+)/g), (match) => match[1]!), ...indexed];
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
      if (entry.startsWith("160000 ")) {
        submodules.add(file);
      }
      // When a directory replaces a submodule, check only the files written inside it.
      if (!(entry.startsWith("040000 ") && (directories.has(file) || indexed?.has(file)))) {
        written.push(file);
      }
    }
  }
  return untrackedAt(git, written, submodules, limit, indexed);
}

/**
 * The untracked files, ignored ones included, that stand where Git would write the files
 * `written`: at most `limit` of them. A submodule or nested clone in the way is named by its
 * folder with a slash at the end. Git does not look inside another repository, so nothing it
 * lists here would tell of the files there. The same goes for files in the folder of a submodule
 * that is not initialized, which Git does not count as untracked, but replaces like any other.
 *
 * Those of `written` that are in `submodules` are submodules. Git makes a folder for each. It
 * leaves one that is there alone, whatever it holds, but replaces a file there or above it.
 */
async function untrackedAt(
  git: GitClient,
  written: string[],
  submodules: Set<string>,
  limit: number,
  indexed?: Set<string>
) {
  if (written.length === 0) {
    return [];
  }
  const root = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const { standsAt, holdsRepository } = checkPath(root);
  const standing = new Map<string, Standing>();
  const repositories = new Set<string>();
  const replaced = new Set<string>();
  for (const run of chunks(written, CHUNK)) {
    // eslint-disable-next-line no-await-in-loop
    for (const [at, found] of (await Promise.all(run.map(standsAt))).entries()) {
      if (found?.folder && submodules.has(run[at]!)) {
        continue;
      }
      if (found?.repository) {
        repositories.add(found.repository + "/");
      } else if (found && !found.folder && indexed?.has(found.path)) {
        replaced.add(found.path);
      } else if (found) {
        standing.set(found.path, found);
      }
    }
  }
  // A case-only rename of a tracked file is safe. Ask Git about the names on disk,
  // including all the untracked contents of a directory that would become a file.
  const spelling = onDisk(root);
  let inTheWay = [...repositories, ...replaced];
  let links = indexed;
  const submodulePaths = async () =>
    (links ??= new Set(submodulesAmong(await git.raw(["ls-files", "--stage", "-z"]))));
  for (const run of chunks([...standing.values()], CHUNK)) {
    if (inTheWay.length >= limit) {
      break;
    }
    // eslint-disable-next-line no-await-in-loop
    const names = await Promise.all(run.map((found) => spelling(found.path)));
    const literal: string[] = [];
    const folders: string[] = [];
    names.forEach((name, at) => {
      if (name === null) {
        inTheWay.push(run[at]!.path);
      } else {
        literal.push(":(literal)" + name);
        if (run[at]!.folder) {
          folders.push(":(literal)" + name);
        }
      }
    });
    if (folders.length > 0) {
      // A folder that becomes a file goes with everything in it, submodules included, which
      // count as tracked.
      // eslint-disable-next-line no-await-in-loop
      const tracked = await git.raw(["ls-files", "--stage", "-z", "--", ...folders]);
      for (const submodule of submodulesAmong(tracked)) {
        /* eslint-disable no-await-in-loop */
        if (
          (await holdsRepository(submodule)) ||
          (await holdsFiles(path.join(root, submodule)).catch(() => false))
        ) {
          inTheWay.push(submodule + "/");
        }
        /* eslint-enable no-await-in-loop */
      }
    }
    if (literal.length > 0) {
      // eslint-disable-next-line no-await-in-loop
      const listed = await git.raw(["ls-files", "--others", "-z", "--", ...literal]);
      const files = listed.split("\0").filter(Boolean);
      const looked = names.filter((name) => name !== null);
      // The files of a large folder are more than one call takes as arguments.
      // eslint-disable-next-line no-await-in-loop
      inTheWay = inTheWay.concat(await named(git, root, looked, files, submodulePaths));
    }
  }
  return [...new Set(inTheWay)].slice(0, limit);
}

/** Those of `files` that are not in the list `known`, nor any file in them. */
function missing(files: string[], known: string[]) {
  const found = new Set(known);
  return files.filter(
    (file) => !found.has(file) && !known.some((other) => other.startsWith(file + "/"))
  );
}

/**
 * What to name for `names`, of which Git lists the files `listed` as untracked. A file in the
 * folder of a submodule that is not initialized is named by that folder. Git lists only some of
 * these, so those of `names` that it does not list as tracked either are looked up.
 */
async function named(
  git: GitClient,
  root: string,
  names: string[],
  listed: string[],
  submodulePaths: () => Promise<Set<string>>
) {
  const others = missing(names, listed);
  let hidden: string[] = [];
  if (others.length > 0) {
    const args = ["ls-files", "-z", "--", ...others.map((file) => ":(literal)" + file)];
    hidden = missing(others, (await git.raw(args)).split("\0"));
  }
  if (listed.length + hidden.length === 0) {
    return [];
  }
  const submodules = await submodulePaths();
  const around = (file: string) => {
    for (let end = file.indexOf("/"); end >= 0; end = file.indexOf("/", end + 1)) {
      const folder = file.slice(0, end);
      if (submodules.has(folder)) {
        return folder;
      }
    }
    return undefined;
  };
  const found = await Promise.all(
    hidden.map(async (file) => {
      const submodule = around(file);
      // `file` can be an empty folder, which holds nothing to lose. A file is no folder to read.
      const holds = submodule && (await holdsFiles(path.join(root, file)).catch(() => true));
      return holds ? submodule + "/" : null;
    })
  );
  return [
    ...found.filter((folder) => folder !== null),
    ...listed.map((file) => {
      const submodule = around(file);
      return submodule === undefined ? file : submodule + "/";
    })
  ];
}

/**
 * Refuse while another repository is among `files`, the obstructions found. Committing or
 * stashing there would not move its folder out of the way.
 */
export function refuseRepositories(files: string[]) {
  const repositories = files.filter((file) => file.endsWith("/"));
  if (repositories.length > 0) {
    throw new Error(
      l10n.t(
        "A submodule or another repository is in a folder where Git would write files: {0}. Move or delete what is in that folder first.",
        repositories.join(", ")
      )
    );
  }
}

/** How many files in the way a refusal names. */
export const NAMED_FILES = 5;

function refuse(files: string[]) {
  if (files.length > 0) {
    refuseRepositories(files);
    throw new Error(
      l10n.t(
        "These files could be overwritten. Stash untracked files and move ignored files first. {0}",
        files.join(", ")
      )
    );
  }
}

/** Refuse before moving a ref if a target tree could cover local files. */
export async function protectUntrackedFiles(
  git: GitClient,
  targets: string[],
  operation: "replace" | "merge" = "replace"
) {
  for (const target of new Set(targets)) {
    // Check one tree at a time, stopping at the first obstruction.
    // eslint-disable-next-line no-await-in-loop
    refuse(await untrackedInTheWay(git, target, NAMED_FILES, operation));
  }
}

/** A commit's full ID, with the ID of the commit to compare it with where that is not its parent. */
type Change = [commit: string, base?: string];

/**
 * The untracked files that Git would replace while it works through `changes` one after the
 * other. Git has no option to spare ignored files while it applies commits, and one that a commit
 * adds and a later one removes is gone at the end.
 *
 * - `apply` writes what each commit adds or changes, as a cherry-pick, a rebase and a stash do.
 *   A file our side stopped tracking counts too: Git writes its new version as a conflict.
 * - `revert` writes what each commit removed or changed.
 * - `visit` checks out any of the commits, so that every file one of them has may be written. The
 *   caller asks about the files of the last commit apart. One that only an earlier commit has is
 *   gone between two commits on the way to the last, so that only such changes are read, from
 *   each parent of a merge. All that merges change adds up to gigabytes in a long history.
 *
 * One process reads all the commits, and a second one the index, so that only the few files
 * that are not tracked now are looked up on disk.
 */
export async function untrackedInChanges(
  git: GitClient,
  changes: Change[],
  how: "apply" | "revert" | "visit" = "apply"
) {
  if (changes.length === 0) {
    return [];
  }
  const output = await readGitWithInput(
    git,
    [
      "diff-tree",
      "--stdin",
      "-r",
      "--root",
      "--no-commit-id",
      "--raw",
      "--no-renames",
      "--ignore-submodules=none",
      "-z",
      ...(how === "visit" ? ["-m", "--diff-filter=DT"] : ["--diff-filter=AMT"]),
      ...(how === "revert" ? ["-R"] : [])
    ],
    changes.map((change) => change.join(" ")).join("\n") + "\n"
  );
  const fields = output.split("\0");
  const written = new Set<string>();
  const replaced = new Set<string>();
  const submodules = new Set<string>();
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const file = fields[index + 1]!;
    const modes = fields[index]!.slice(1).split(" ", 2);
    // A submodule is a folder Git leaves alone, whatever it holds, unless a file replaces it.
    if ((how === "visit" ? modes : modes.slice(1)).some((mode) => !/^(?:00|16)0000$/.test(mode))) {
      (modes.includes("160000") ? replaced : written).add(file);
    } else {
      submodules.add(file);
    }
  }
  for (const file of [...replaced, ...written]) {
    submodules.delete(file);
  }
  if (written.size + submodules.size > 0) {
    for (const file of (await git.raw(["ls-files", "-z"])).split("\0")) {
      written.delete(file);
      submodules.delete(file);
    }
  }
  return untrackedAt(git, [...replaced, ...written, ...submodules], submodules, NAMED_FILES);
}

/** Refuse before Git works through `changes` when it would replace a local file on the way. */
export async function protectFromChanges(...args: Parameters<typeof untrackedInChanges>) {
  refuse(await untrackedInChanges(...args));
}

/**
 * Refuse before Git checks out `target`, or fast-forwards to it, while a submodule's folder holds
 * something that would go. Git itself refuses to replace other untracked files, and ignored ones
 * with `--no-overwrite-ignore`. But where the target has a file in place of a submodule, it deletes
 * the folder with all the work in it. `target` is a full ref or a commit ID.
 */
export async function protectSubmodules(git: GitClient, target: string) {
  const found = await git
    .raw(["rev-parse", `${target}^{commit}`, "HEAD^{commit}"])
    // Without either of them, Git says what is wrong, or has nothing to replace.
    .catch(() => "");
  const [to, head] = found.split("\n");
  if (to && head && to !== head) {
    refuseRepositories(await untrackedInChanges(git, [[to, head]]));
  }
}
