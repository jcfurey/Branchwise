import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";

import type { RepositoryEffect } from "@/backend/actions/repository";
import type { GitClient } from "@/backend/gitClient";
import { readRevisions, type Revision } from "@/backend/queries/revisions";
import { lacksFileContents } from "@/backend/utils/partialClone";
import { imageType } from "@/shared/image";
import { abbrevCommit } from "@/shared/string";
import type { DiffRequest } from "@/types";
import { run } from "@/window/programs";

/** Zed takes the files of a diff on its command line, which can only be so long. */
const MOST_DIFFS = 100;
/** How long the files written for Zed are kept. It may have them open after the window closed. */
const KEEP_MS = 24 * 60 * 60_000;

/** One side of a comparison: a file on disk, a version Git keeps, or nothing where there is none. */
type Side = { disk: string } | { file: string; revision: Revision | null };
type Pair = [before: Side, after: Side];

/** `file` of the commit `id` names, or no file when it is null. */
const sideAt = (file: string, id: string | null): Side => ({
  file,
  revision: id === null ? null : { id, path: file }
});
/** The same for the contents Git keeps as the object `id`. */
const sideOf = (file: string, id: string | null): Side => ({
  file,
  revision: id === null ? null : { id, path: null }
});

/** The command-line tool of Zed, where its installers put it when it is not on the PATH. */
export function findZed(platform = process.platform, env: NodeJS.ProcessEnv = process.env): string {
  const names = { win32: ["zed.exe"], linux: ["zed", "zeditor"] }[platform as string] ?? ["zed"];
  const folders = (env.PATH ?? "").split(path.delimiter).filter(Boolean);
  const places = [
    ...folders.flatMap((folder) => names.map((name) => path.join(folder, name))),
    ...(platform === "darwin" ? ["/Applications/Zed.app/Contents/MacOS/cli"] : [])
  ];
  return places.find((place) => existsSync(place)) ?? names[0]!;
}

/**
 * `segment` of a path that Git recorded, as the name of a file here. Git can record names that
 * would lead out of the folder, or that some systems do not take.
 */
function safeName(segment: string) {
  const name = segment
    // eslint-disable-next-line no-control-regex -- Windows takes no control characters in a name.
    .replaceAll(/[<>:"|?*\\\u0000-\u001F]/g, "_")
    .replace(/[. ]+$/, "_");
  return name === "" ? "_" : name;
}

/** Forget the files written for Zed in earlier days. */
async function tidy(folder: string) {
  const names = await readdir(folder).catch(() => []);
  await Promise.all(
    names.map(async (name) => {
      const entry = path.join(folder, name);
      const { mtimeMs } = await stat(entry);
      if (Date.now() - mtimeMs > KEEP_MS) {
        await rm(entry, { recursive: true, force: true });
      }
    })
  );
}

/**
 * Opens files and comparisons in Zed. Zed compares files on disk, so the versions that Git keeps
 * are written into `folder` first, which is this program's own.
 */
export function createZed({ command, folder }: { command: string; folder: string }) {
  void tidy(folder).catch(() => {});

  async function zed(args: string[]) {
    try {
      await run(command, args);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new Error(
          l10n.t("Zed's command-line tool was not found. Install it from Zed with “cli: install”."),
          { cause: error }
        );
      }
      throw error;
    }
  }

  /** The paths of `sides` on disk, in their order, once those that Git keeps are written there. */
  async function onDisk(git: GitClient, sides: Side[]): Promise<string[]> {
    const wanted = sides.flatMap((side) =>
      "revision" in side && side.revision !== null ? [side.revision] : []
    );
    const contents = (
      await readRevisions(git, git.folder, wanted, await lacksFileContents(git))
    ).values();
    await mkdir(folder, { recursive: true, mode: 0o700 });
    const root = await mkdtemp(path.join(folder, "files-"));
    return await Promise.all(
      sides.map(async (side, index) => {
        if ("disk" in side) {
          return side.disk;
        }
        const { file, revision } = side;
        const content = revision === null ? null : contents.next().value;
        const label = revision === null ? "none" : revision.id.replace(/^[0-9a-f]+/, abbrevCommit);
        const place = path.join(root, `${index + 1}-${label}`, ...file.split("/").map(safeName));
        await mkdir(path.dirname(place), { recursive: true });
        // Only to be looked at: what is changed here goes nowhere.
        await writeFile(place, content ?? "", { mode: 0o400 });
        return place;
      })
    );
  }

  async function openPairs(git: GitClient, pairs: Pair[]) {
    if (pairs.length === 0) {
      throw new Error(l10n.t("There are no changed files to show."));
    }
    const shown = pairs.slice(0, MOST_DIFFS);
    const places = await onDisk(git, shown.flat());
    const args = shown.flatMap((pair, index) => {
      const both = places.slice(index * 2, index * 2 + 2);
      // Zed compares text. It shows a picture by itself, so each version opens on its own.
      return pair.every((side) => imageType("disk" in side ? side.disk : side.file))
        ? both.filter((_, at) => "disk" in pair[at]! || pair[at]!.revision !== null)
        : ["--diff", both[0]!, both[1]!];
    });
    await zed(args);
    if (pairs.length > MOST_DIFFS) {
      throw new Error(
        l10n.t(
          "Only the first {0} of {1} changed files are open.",
          String(MOST_DIFFS),
          String(pairs.length)
        )
      );
    }
  }

  return {
    /** Open the diff of one file between a commit and its first parent. */
    async openCommitDiff(git: GitClient, request: DiffRequest) {
      const { commitHash, oldFilePath, newFilePath, type } = request;
      await openPairs(git, [
        [
          sideAt(oldFilePath, type === "A" ? null : `${commitHash}^`),
          sideAt(newFilePath, type === "D" ? null : commitHash)
        ]
      ]);
    },

    /** Open what an action that only looks produced. */
    async openEffect(git: GitClient, effect: RepositoryEffect) {
      switch (effect?.kind) {
        case "diff":
          return openPairs(git, [
            [sideAt(effect.before, effect.left), sideAt(effect.after, effect.right)]
          ]);
        case "changes":
          return openPairs(
            git,
            effect.files.map(({ before, after, left, right }) => [
              sideAt(before, left),
              sideAt(after, right)
            ])
          );
        case "workingTreeDiff":
          return openPairs(git, [
            [
              sideOf(effect.before, effect.left),
              effect.workingPath === null
                ? sideOf(effect.after, effect.right)
                : { disk: effect.workingPath }
            ]
          ]);
        case "restoreDiff":
          return openPairs(git, [
            [
              effect.exists ? { disk: effect.destination } : sideAt(effect.sourcePath, null),
              sideAt(effect.sourcePath, effect.hash)
            ]
          ]);
        case "historicalFile":
          return zed(await onDisk(git, [sideAt(effect.path, effect.hash)]));
        // With the marks Git left in it, which Zed has its own buttons for.
        case "conflict":
          if (effect.status === "DD") {
            throw new Error(
              l10n.t(
                "Both sides deleted {0}. Stage its deletion to resolve the conflict.",
                path.basename(effect.path)
              )
            );
          }
          return zed([effect.path]);
        case "workingFile":
          return zed([effect.path]);
        case "document": {
          await mkdir(folder, { recursive: true, mode: 0o700 });
          const place = path.join(await mkdtemp(path.join(folder, "files-")), "changes.diff");
          await writeFile(place, effect.text, { mode: 0o400 });
          return zed([place]);
        }
        case "nestedRepository":
          throw new Error(
            l10n.t(
              "{0} is a separate Git repository inside this one, so its files are not changes of this repository.",
              effect.path
            )
          );
        // From actions that change something, which this window refuses.
        case "worktree":
        case "reveal":
        case "restored":
        case undefined:
          return undefined;
      }
    }
  };
}

export type Zed = ReturnType<typeof createZed>;
