import { realpathSync } from "node:fs";
import path from "node:path";

import * as vscode from "vscode";

import type { RepositoryAction } from "@/backend/types";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { detach } from "@/extension/util/detach";

/**
 * Where `file` really is: symbolic links followed, and on Windows and macOS the spelling the
 * disk has. A file that does not exist yet is placed in its folder's real location.
 */
function realLocation(file: string): string {
  try {
    return realpathSync.native(file);
  } catch {
    const folder = path.dirname(file);
    return folder === file ? file : path.join(realLocation(folder), path.basename(file));
  }
}

/** Windows and macOS take two spellings that differ only in case for one file. */
const IGNORES_CASE = process.platform === "win32" || process.platform === "darwin";

/** One name for a file however it was reached, to compare with another. */
function fileKey(file: string) {
  const key = normalizeRepoPath(realLocation(file));
  return IGNORES_CASE ? key.toLowerCase() : key;
}

/**
 * Whether an editor holds unsaved changes to `file`, given relative to `repo`. The editor may
 * name the file by another path than Git does: through a symbolic link the workspace was
 * opened by, or in another case.
 */
function hasUnsavedEditor(repo: string, file: string) {
  const unsaved = vscode.workspace.textDocuments.filter(
    (document) => document.isDirty && document.uri.scheme === "file"
  );
  if (unsaved.length === 0) {
    return false;
  }
  const target = fileKey(path.join(repo, file));
  return unsaved.some((document) => fileKey(document.uri.fsPath) === target);
}

/**
 * Refuse to restore a file, or to undo a restore, over unsaved edits: saving them afterwards
 * would silently replace what Git just wrote. A preview only warns.
 */
export function checkUnsavedEditors(repo: string, action: RepositoryAction) {
  if (action.kind === "restoreFile" || action.kind === "undoRestore") {
    const file = action.kind === "restoreFile" ? action.plan.destination : action.backup.path;
    if (hasUnsavedEditor(repo, file)) {
      throw new Error(
        vscode.l10n.t(
          "Save or revert the unsaved changes to {0} in the editor first; saving them later would undo the restore.",
          file
        )
      );
    }
  } else if (action.kind === "previewFileRestore") {
    const file = action.plan.destination;
    if (hasUnsavedEditor(repo, file)) {
      detach(
        vscode.window.showWarningMessage(
          vscode.l10n.t(
            "The preview shows unsaved changes to {0}. Save or revert them before restoring.",
            file
          )
        ),
        "The preview warning"
      );
    }
  }
}
