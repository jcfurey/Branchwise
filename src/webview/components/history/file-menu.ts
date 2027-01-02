import type { HistoryFilter, TreeEntry } from "@/backend/types";
import { openFileHistory, openRestoreFile } from "@/webview/components/history/HistoryTools";
import { copyToClipboard } from "@/webview/lib/actions/clipboard";
import { sendRepositoryAction } from "@/webview/lib/repository-actions";
import type { ContextMenuEntry } from "@/webview/types";

export function fileContextMenu(
  hash: string,
  file: string,
  before = file,
  deleted = false,
  destination = file
): ContextMenuEntry[] {
  const revision = deleted ? hash + "^" : hash;
  const historicalPath = deleted ? before : file;
  return [
    {
      title: window.l10n.fileHistory,
      onClick: () => openFileHistory(historicalPath, revision),
      looks: true
    },
    {
      title: window.l10n.openHistoricalFile,
      onClick: () =>
        sendRepositoryAction({ kind: "viewHistoricalFile", hash: revision, path: historicalPath }),
      looks: true
    },
    {
      title: window.l10n.restoreHistoricalFile,
      onClick: () => openRestoreFile(revision, historicalPath, destination || file)
    }
  ];
}

/** The entry that opens how commit `hash` of a line history changed the lines it follows. */
export function lineChangesEntry(hash: string, filter: HistoryFilter): ContextMenuEntry {
  return {
    title: window.l10n.lineChanges,
    onClick: () =>
      sendRepositoryAction({
        kind: "viewLineChanges",
        hash,
        path: filter.path,
        lines: filter.lines ?? "",
        revision: filter.revision
      }),
    looks: true
  };
}

/**
 * The menu of an entry in a commit's whole tree. A submodule has no contents of its own to open,
 * so it offers only its path and its history.
 */
export function treeFileMenu(hash: string, entry: TreeEntry): ContextMenuEntry[] {
  const { path } = entry;
  const open: ContextMenuEntry[] =
    entry.kind === "submodule"
      ? []
      : [
          {
            title: window.l10n.openHistoricalFile,
            onClick: () => sendRepositoryAction({ kind: "viewHistoricalFile", hash, path }),
            looks: true
          },
          {
            title: window.l10n.openCurrentFile,
            onClick: () => sendRepositoryAction({ kind: "viewCurrentFile", path }),
            looks: true
          }
        ];
  return [
    ...open,
    {
      title: window.l10n.copyPath,
      onClick: () => void copyToClipboard(window.l10n.typeFilePath, path),
      looks: true
    },
    { title: window.l10n.fileHistory, onClick: () => openFileHistory(path, hash), looks: true }
  ];
}
