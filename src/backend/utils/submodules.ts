import { type FileHandle, lstat, mkdir, mkdtemp, open, readdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { createGit, gitEnvironment, gitProcessOf } from "@/backend/gitClient";
import { runGit } from "@/backend/utils/runGit";
import { CHUNK, chunks, NAMED_FILES, untrackedInChanges } from "@/backend/utils/untracked";

/** A submodule that an update is about to check out. */
type Submodule = {
  /** Its path from the root of the repository the update starts in. */
  at: string;
  /**
   * Where Git keeps its Git directory once it is cloned, or `null` when `.gitmodules` does not
   * name it. Git does not clone it then, but still makes a folder for it.
   */
  directory: string | null;
  /** The commit to check out, or `null` while that is not known. */
  commit: string | null;
};

/** The names Git keeps submodules under, by their paths, from the `.gitmodules` that `source` names. */
async function submoduleNames(run: (args: string[]) => Promise<string>, source: string) {
  const args = ["config", "-z", source, "--get-regexp", "^submodule\\..*\\.path$"];
  const names = new Map<string, string>();
  // Without a `.gitmodules`, or with none of these in it, Git fails.
  for (const entry of (await run(args).catch(() => "")).split("\0")) {
    const end = entry.indexOf("\n");
    if (end > 0) {
      names.set(entry.slice(end + 1), entry.slice("submodule.".length, end - ".path".length));
    }
  }
  return names;
}

/**
 * Refuse to initialize the submodule at `link` with `commit`, or one inside it, while its folder
 * holds files that would be lost. Git clones a submodule only into an empty folder. But the Git
 * directory of one that was removed from its folder stays behind, and Git then checks out over
 * whatever stands in the folder. No commit or stash of the repository holds files that are there,
 * so nothing could bring them back. Where the submodule is initialized, Git spares changed and
 * untracked files, but not ignored ones, and `git submodule` has no option for that.
 */
export async function protectFromInitializing(
  git: SimpleGit,
  root: string,
  link: string,
  commit: string,
  binary: string
) {
  const signal = gitProcessOf(git)?.abort;
  // A submodule's address comes from others. `git submodule` says so to what it starts, and Git
  // then fetches only over the protocols that are always allowed.
  const variables = { GIT_OPTIONAL_LOCKS: "0", GIT_PROTOCOL_FROM_USER: "0" };
  const run = (args: string[], env = {}, input = "") =>
    runGit(git, args, binary, { ...gitEnvironment(), ...variables, ...env }, false, input);

  // Like Git, fetch in one submodule after the other. A server may turn away many connections at
  // once, and each may ask for a password.
  let fetching: Promise<unknown> = Promise.resolve();

  /** What `submodule` would replace in its folder, as paths from the root, folders with a slash. */
  const inTheWay = async ({ at, directory, commit: target }: Submodule): Promise<string[]> => {
    const folder = path.join(root, at);
    const [standing, found] = await Promise.all([
      lstat(folder).catch(() => null),
      readdir(folder, { withFileTypes: true }).catch(() => null)
    ]);
    if (standing === null) {
      return [];
    }
    const initialized = found?.some(({ name }) => name === ".git") ?? false;
    if (found === null || (!initialized && !standing.isDirectory())) {
      // A file or a link in place of the folder.
      return [at];
    }
    if (found.length === 0 || directory === null) {
      return [];
    }
    let own = directory;
    if (initialized) {
      // With a `.git` that is no repository, Git finds the one around the folder, and a prefix.
      const args = ["-C", folder, "rev-parse", "--absolute-git-dir", "--show-prefix"];
      own = /^([\s\S]+)\n\n$/.exec(await run(args).catch(() => ""))?.[1] ?? "";
      if (own === "") {
        return [];
      }
    }
    const inside = (args: string[], env = {}, input = "") =>
      run([`--git-dir=${own}`, `--work-tree=${folder}`, ...args], env, input);
    const has = () =>
      inside(["cat-file", "-e", `${target}^{commit}`]).then(
        () => true,
        () => false
      );
    let known = target !== null && (await has());
    if (target !== null && !known) {
      // Git would fetch it now, in the submodule's folder and in these two steps. What the commit
      // replaces can only be told once it is here. If that fails, the update says why. Named on
      // standard input, the commit comes from the remote that Git picks, whatever its name is.
      const fetched = fetching.then(async () => {
        for (const from of [[], ["--no-all", "--stdin"]]) {
          // eslint-disable-next-line no-await-in-loop
          await inside(["-C", folder, "fetch", "--quiet", ...from], {}, target).catch(() => {});
          // eslint-disable-next-line no-await-in-loop
          if (await has()) {
            return true;
          }
        }
        return false;
      });
      fetching = fetched;
      known = await fetched;
    }
    if (!initialized && !known) {
      return found.map((entry) => `${at}/${entry.name}${entry.isDirectory() ? "/" : ""}`);
    }
    let replaced: string[] = [];
    if (!initialized) {
      replaced = await differing(inside, folder, target!);
    } else if (known) {
      const head = (await inside(["rev-parse", "HEAD"]).catch(() => "")).replace(/\n$/, "");
      // Git leaves a submodule that is at the commit already as it is.
      if (head !== "" && head !== target) {
        replaced = await untrackedInChanges(createGit(folder, binary, signal), [[target!, head]]);
      }
    }
    // Without the commit, the submodules of the current one stand in for its own.
    const revision = known ? target! : "HEAD";
    const names = await submoduleNames(inside, `--blob=${revision}:.gitmodules`);
    // A submodule whose clone was stopped has no commit yet.
    const tree = await inside(["ls-tree", "-r", "-z", revision]).catch(() => "");
    const nested = [...tree.matchAll(/(?:^|\0)160000 commit ([0-9a-f]+)\t([^\0]+)/g)].map(
      async ([, hash = "", file = ""]) => {
        const name = names.get(file);
        const files = await inTheWay({
          at: `${at}/${file}`,
          directory: name === undefined ? null : path.join(own, "modules", name),
          commit: known ? hash : null
        });
        if (!initialized || files.length === 0) {
          return files;
        }
        const stays = await staying(inside, file);
        return stays === null ? files : files.filter((entry) => stays(entry.slice(at.length + 1)));
      }
    );
    const files = [
      ...replaced.map((file) => `${at}/${file}`),
      ...(await Promise.all(nested)).flat()
    ];
    // A file in place of a submodule can be found from both sides.
    return [...new Set(files)];
  };

  const [directory, written, staged] = await Promise.all([
    run(["rev-parse", "--absolute-git-dir"]),
    submoduleNames(run, `--file=${path.join(root, ".gitmodules")}`),
    submoduleNames(run, "--blob=:.gitmodules")
  ]);
  const name = written.get(link) ?? staged.get(link);
  if (name === undefined) {
    // Git does not know where to clone it from and says so.
    return;
  }
  const files = await inTheWay({
    at: link,
    directory: path.join(directory.replace(/\n$/, ""), "modules", name),
    commit
  });
  // Stopped halfway, the search cannot tell what is in the way.
  signal?.throwIfAborted();
  if (files.length > 0) {
    throw new Error(
      l10n.t(
        "Files are in the way of the submodule {0}: {1}. Move or delete them first.",
        link,
        files.slice(0, NAMED_FILES).join(", ")
      )
    );
  }
}

/** Whether `file` is `other` or stands in it, a folder with a slash at the end. */
function within(file: string, other: string) {
  return file === other || (other.endsWith("/") && file.startsWith(other));
}

/**
 * What stays when Git checks out a commit that has a submodule at `file`, where the current one has
 * a file or a folder of files. Git first removes those, or refuses while they are changed, so only
 * what it does not track can be in the submodule's way. The answer tells whether a path is or holds
 * such a file, and is `null` when Git tracks no files at `file`.
 */
async function staying(inside: (args: string[]) => Promise<string>, file: string) {
  const at = ["-z", "--", `:(literal)${file}`];
  const tracked = await inside(["ls-files", "--stage", ...at]);
  if (tracked === "" || tracked.startsWith("160000 ")) {
    return null;
  }
  const untracked = (await inside(["ls-files", "--others", "--directory", ...at])).split("\0");
  return (name: string) =>
    untracked.some((other) => other !== "" && (within(name, other) || within(other, name)));
}

/** Whether anything but folders is in `folder`, at any depth. */
async function holdsFiles(folder: string) {
  const found = await readdir(folder, { recursive: true, withFileTypes: true });
  return found.some((entry) => !entry.isDirectory());
}

/** How many bytes of two files are compared at a time. */
const PIECE = 1 << 20;

/**
 * Whether the regular file `whole` starts with all that the regular file `part` holds. A stop is
 * most likely to cut a large file short, so neither is read into memory at once.
 */
async function startsWith(whole: string, part: string) {
  const files: FileHandle[] = [];
  try {
    const [all, some] = await Promise.all([lstat(whole), lstat(part)]);
    if (!all.isFile() || !some.isFile() || some.size > all.size) {
      return false;
    }
    files.push(await open(whole));
    files.push(await open(part));
    const buffers = files.map(() => Buffer.alloc(Math.min(some.size, PIECE)));
    for (let at = 0; at < some.size; at += PIECE) {
      const length = Math.min(some.size - at, PIECE);
      // eslint-disable-next-line no-await-in-loop
      const [text, start] = await Promise.all(
        files.map(async (file, index) => {
          const { bytesRead, buffer } = await file.read(buffers[index]!, 0, length, at);
          return buffer.subarray(0, bytesRead);
        })
      );
      if (!text!.equals(start!)) {
        return false;
      }
    }
    return true;
  } catch {
    // Git could not write it.
    return false;
  } finally {
    await Promise.all(files.map((file) => file.close()));
  }
}

/**
 * The files in the work tree `work` of a repository that checking out `commit` over them would
 * change or remove. An index of its own lets Git compare them as it would after the checkout, with
 * the line endings and filters that `.gitattributes` asks for. Files that only a mode tells apart
 * hold nothing to lose.
 */
async function differing(
  inside: (args: string[], env?: NodeJS.ProcessEnv) => Promise<string>,
  work: string,
  commit: string
) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "branchwise-submodule-"));
  const env = { GIT_INDEX_FILE: path.join(folder, "index") };
  try {
    await inside(["read-tree", commit], env);
    const [changed, killed] = await Promise.all([
      inside(
        [
          "-c",
          "core.fileMode=false",
          // Without this, Git names every file that it has not looked at since the index was made.
          "-c",
          "diff.autoRefreshIndex=true",
          "diff",
          "--name-only",
          "--diff-filter=MT",
          // What stands where a submodule goes is looked at apart.
          "--ignore-submodules=all",
          "-z"
        ],
        env
      ),
      // A file where a folder goes, or a folder where a file goes. Git's own option to leave out
      // empty folders also leaves out one whose files are all in folders inside it.
      inside(["ls-files", "--killed", "--directory", "-z"], env)
    ]);
    const names = [...new Set(killed.split("\0"))].filter(Boolean);
    const full = await Promise.all(
      names.map(async (name) => !name.endsWith("/") || (await holdsFiles(path.join(work, name))))
    );
    const lost = new Set(names.filter((_name, at) => full[at]));
    // Some files count as changed as soon as Git has written them, such as one that was committed
    // with other line endings than `.gitattributes` asks for, and a stopped checkout leaves one
    // cut short. Git writes the changed files elsewhere to show that nothing else is in them.
    const written = path.join(folder, "files");
    for (const run of chunks(changed.split("\0").filter(Boolean), CHUNK)) {
      if (lost.size >= NAMED_FILES) {
        break;
      }
      /* eslint-disable no-await-in-loop */
      await mkdir(written);
      const args = [`--work-tree=${written}`, "checkout-index", "--quiet", "--", ...run];
      await inside(args, env).catch(() => {});
      for (const file of run) {
        if (!(await startsWith(path.join(written, file), path.join(work, file)))) {
          lost.add(file);
        }
      }
      await rm(written, { recursive: true, force: true });
      /* eslint-enable no-await-in-loop */
    }
    return [...lost];
  } finally {
    await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  }
}
