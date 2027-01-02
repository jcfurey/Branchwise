import type { RepositoryAction } from "@/backend/types";

const VIEWS: ReadonlySet<RepositoryAction["kind"]> = new Set<RepositoryAction["kind"]>([
  "viewWorkingTreeFile",
  "viewRangeFile",
  "viewHistoricalFile",
  "viewCurrentFile",
  "viewCommitChanges",
  "viewLineChanges",
  "viewRangeChanges",
  "previewFileRestore"
]);

/** Whether `action` only opens something in the editor and leaves everything as it is. */
export function onlyLooks(action: RepositoryAction): boolean {
  return VIEWS.has(action.kind) || (action.kind === "stash" && action.operation === "inspect");
}
