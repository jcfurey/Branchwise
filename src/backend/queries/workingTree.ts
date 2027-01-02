import type { GitClient } from "@/backend/gitClient";
import type { WorkingTreeFile } from "@/backend/types";

/**
 * Count each changed path once. Only the expanded row needs the names, so a graph refresh can
 * skip over them without allocating strings and objects for every file. A rename or copy in
 * either status column has one extra NUL-terminated field, the original name.
 */
export async function countChangedEntries(
  git: GitClient,
  visit?: (status: string, path: string, oldPath: string) => void
) {
  const output = await git.raw(["status", "--porcelain=v1", "-z", "--untracked-files=all"]);
  let count = 0;
  for (let start = 0; start < output.length;) {
    const end = output.indexOf("\0", start);
    const paired = "RC".includes(output[start]!) || "RC".includes(output[start + 1]!);
    const last = paired ? output.indexOf("\0", end + 1) : end;
    if (end < start + 3 || last < 0) {
      throw new Error("Unexpected git status output");
    }
    if (visit) {
      const path = output.slice(start + 3, end);
      visit(output.slice(start, start + 2), path, paired ? output.slice(end + 1, last) : path);
    }
    count++;
    start = last + 1;
  }
  return count;
}

export async function loadWorkingTree(git: GitClient): Promise<WorkingTreeFile[]> {
  const files: WorkingTreeFile[] = [];
  await countChangedEntries(git, (status, path, oldPath) => {
    if (["DD", "AU", "UD", "UA", "DU", "AA", "UU"].includes(status)) {
      files.push({ path, oldPath, status, group: "conflicts" });
    } else if (status === "??") {
      // With every untracked file listed, only a nested repository stays a folder.
      files.push(
        path.endsWith("/")
          ? { path, oldPath, status: "?", group: "untracked", repository: true }
          : { path, oldPath, status: "?", group: "untracked" }
      );
    } else {
      if (status[0] !== " ") {
        files.push({ path, oldPath, status: status[0]!, group: "staged" });
      }
      if (status[1] !== " ") {
        files.push({
          path,
          oldPath: /[RC]/.test(status[1]!) ? oldPath : path,
          status: status[1]!,
          group: "unstaged"
        });
      }
    }
  });
  return files;
}
