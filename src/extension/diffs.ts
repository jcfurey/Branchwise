import * as vscode from "vscode";

import type { RepositoryEffect } from "@/backend/actions/repository";
import { gitClientFactory } from "@/backend/gitClient";
import { encodeDiffBlobUri, encodeDiffDocUri } from "@/extension/diff-doc-provider";
import { asFileUri } from "@/extension/diff-file-provider";
import { previewKind } from "@/extension/file-preview";
import { isImageChange, openImageDiff } from "@/extension/image-diff";
import { detach } from "@/extension/util/detach";
import { logger } from "@/extension/util/logger";
import { abbrevCommit } from "@/shared/string";
import type { DiffRequest } from "@/types";

/** The commit id a diff URI names for a side that does not exist; its document is empty. */
const NO_COMMIT = "0".repeat(40);

/** A diff side in an editor title: the short commit, or `∅` for a side that does not exist. */
export function sideLabel(commit: string | null) {
  return commit === null ? "∅" : abbrevCommit(commit);
}

/** A file on one side of a comparison: its document, which is empty where it does not exist. */
type DiffSide = { uri: vscode.Uri; file: string; exists: boolean };

/** `file` of `repo` at `commit`, which is null on a side that does not have the file. */
export function sideAt(repo: string, file: string, commit: string | null): DiffSide {
  return { uri: encodeDiffDocUri(repo, file, commit ?? NO_COMMIT), file, exists: commit !== null };
}

/** The same for the contents Git keeps as `blob`. */
export function sideOf(repo: string, file: string, blob: string | null): DiffSide {
  return { uri: encodeDiffBlobUri(repo, file, blob), file, exists: blob !== null };
}

/** A file on disk, by its absolute path. */
export function sideOnDisk(file: string): DiffSide {
  return { uri: vscode.Uri.file(file), file, exists: true };
}

/** Compare two sides as text, whatever editor VS Code has for files of that name. */
async function showTextDiff(left: DiffSide, right: DiffSide, title: string) {
  await vscode.commands.executeCommand("vscode.diff", left.uri, right.uri, title, {
    preview: true,
    override: false
  });
}

/**
 * Compare two sides, in the editor VS Code has for files of that name. Its previews, such as the
 * one for images, read a file on each side and fail without one, so a file that exists on only
 * one side opens by itself there.
 */
export async function showDiff(left: DiffSide, right: DiffSide, title: string) {
  const sides = [left, right].filter(({ exists }) => exists);
  const [kind = null, ...others] = new Set(sides.map(({ file }) => previewKind(file)));
  if (others.length > 0) {
    // A picture beside something else has no preview that could show both.
    await showTextDiff(left, right, title);
    return;
  }
  const options = { preview: true };
  if (kind === null) {
    await vscode.commands.executeCommand("vscode.diff", left.uri, right.uri, title, options);
    return;
  }
  const files = sides.map(({ uri }) => (uri.scheme === "file" ? uri : asFileUri(uri)));
  await (files.length === 2
    ? vscode.commands.executeCommand("vscode.diff", ...files, title, options)
    : vscode.commands.executeCommand("vscode.open", files[0], options, title));
}

/**
 * Open every file of `effect` in VS Code's multi-file diff editor, with the same documents a diff
 * of one file would show. `vscode.changes` is there in every VS Code the manifest allows, but
 * should it fail, the first file opens on its own and the user is told why.
 */
export async function showChanges(
  repo: string,
  effect: Extract<RepositoryEffect, { kind: "changes" }>
) {
  const sides = effect.files.map((file) => ({
    name: file.after.slice(file.after.lastIndexOf("/") + 1),
    left: sideAt(repo, file.before, file.left),
    right: sideAt(repo, file.after, file.right)
  }));
  const [first] = sides;
  if (first === undefined) {
    detach(
      vscode.window.showInformationMessage(vscode.l10n.t("There are no changed files to show.")),
      "The empty changes notice"
    );
    return;
  }
  try {
    // Each entry is the resource it stands for, then the two sides.
    await vscode.commands.executeCommand(
      "vscode.changes",
      effect.title,
      sides.map(({ left, right }) => [right.uri, left.uri, right.uri])
    );
  } catch (error) {
    logger.debug("The multi-file diff editor did not open", error);
    await showDiff(first.left, first.right, `${first.name} (${effect.title})`);
    detach(
      vscode.window.showInformationMessage(
        vscode.l10n.t(
          "VS Code could not show all the changes in one editor, so only the first file's changes are open: {0}",
          error instanceof Error ? error.message : String(error)
        )
      ),
      "The single diff notice"
    );
  }
}

/** Open the diff of one file between a commit and its first parent, as an image where it is one. */
export async function openCommitDiff(request: DiffRequest, gitPath: string) {
  const { repo, commitHash, oldFilePath, newFilePath, type } = request;
  const short = abbrevCommit(commitHash);
  const name = newFilePath.slice(newFilePath.lastIndexOf("/") + 1);
  const change =
    type === "A"
      ? vscode.l10n.t("Added by {0}", short)
      : type === "D"
        ? vscode.l10n.t("Deleted by {0}", short)
        : `${short}^ ↔ ${short}`;
  const title = `${name} (${change})`;
  // The left side is the old path at the first parent, so an added file compares with nothing.
  const left = { ...sideAt(repo, oldFilePath, `${commitHash}^`), exists: type !== "A" };
  const right = { ...sideAt(repo, newFilePath, commitHash), exists: type !== "D" };
  try {
    if (isImageChange(request)) {
      await openImageDiff(gitClientFactory(repo, gitPath).getInstance(), {
        commit: commitHash,
        oldFilePath,
        newFilePath,
        type,
        title,
        labels: [`${short}^`, short],
        openTextDiff: () => showTextDiff(left, right, title)
      });
    } else {
      await showDiff(left, right, title);
    }
  } catch (error) {
    throw new Error(`Unable to open the diff of ${newFilePath} at ${short}`, { cause: error });
  }
}
