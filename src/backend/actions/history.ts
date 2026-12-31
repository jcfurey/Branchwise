import {
  chmod,
  lstat,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { requireIdle, withRecoveryEditor } from "@/backend/actions/rebase";
import type { RepositoryEffect } from "@/backend/actions/repository";
import { gitClientFactory, gitEnvironment } from "@/backend/gitClient";
import { commitDetails } from "@/backend/queries/commitDetails";
import { loadBatchPlan, loadStagedPlan, sourceFile } from "@/backend/queries/history";
import { lineChanges, lineSpan } from "@/backend/queries/lineHistory";
import { loadWorkspace, submoduleLinks } from "@/backend/queries/workspace";
import type { HistoryAction, RestoreBackup, WorkspaceEntry } from "@/backend/types";
import { checkedWorktreePath, fileSnapshot, repoFile } from "@/backend/utils/history";
import { keptOnlyByHead } from "@/backend/utils/keptCommits";
import { readBlob, runGit, writeBlob } from "@/backend/utils/runGit";
import { abbrevCommit } from "@/backend/utils/string";
import { protectFromInitializing } from "@/backend/utils/submodules";
import { protectFromChanges } from "@/backend/utils/untracked";
import { requireBranchName, requireCurrentBranch, resolveCommit } from "@/backend/utils/validation";

/**
 * Keep the destination's current contents as a Git object before a restore replaces them, byte
 * for byte and without filters, unless the file is missing or already holds the source.
 */
async function backupFile(
  git: SimpleGit,
  file: string,
  source: { mode: string; blob: string }
): Promise<Omit<RestoreBackup, "path" | "after"> | null> {
  const destination = await checkedWorktreePath(git, file);
  const stat = await lstat(destination).catch(() => null);
  if (stat === null) {
    return null;
  }
  const symlinked = stat.isSymbolicLink();
  const content = symlinked
    ? Buffer.from(await readlink(destination))
    : await readFile(destination);
  const blob = await writeBlob(git, content);
  const mode = symlinked ? "120000" : stat.mode & 0o111 ? "100755" : "100644";
  return blob === source.blob && mode === source.mode
    ? null
    : { blob, mode: stat.mode, symlink: symlinked };
}

/**
 * Refuse to update a submodule whose detached HEAD holds commits made there. An update checks
 * out the recorded commit, and commits on no branch are then only in the submodule's reflog. A
 * HEAD that a checkout put where it is holds nobody's work, even at a commit no branch has: an
 * update itself fetches a recorded commit by its ID when no branch of the remote contains it.
 */
async function requireNoWorkOnDetachedHead(child: SimpleGit, entry: WorkspaceEntry) {
  if (!entry.detached || entry.head === null || entry.head === entry.recorded) {
    return;
  }
  if (!(await keptOnlyByHead(child, entry.head))) {
    return;
  }
  const arrival = await child.raw(["reflog", "-1", "--format=%gs", "HEAD"]).catch(() => "");
  if (arrival.startsWith("checkout:")) {
    return;
  }
  throw new Error(
    l10n.t(
      "The submodule {0} has commits on a detached HEAD that no branch or tag keeps, and updating it would leave them behind. Create a branch there first.",
      entry.submodulePath ?? entry.path
    )
  );
}

/**
 * Put back to uninitialized the submodules at and below `folder` that an update began and did not
 * finish. `before` are the submodules that were there when it started. Git would not go on with
 * them: it refuses a submodule without a commit, does not replace the files that a stopped
 * checkout left, and takes a clone at the recorded commit for complete although it has no files
 * yet. Where the `.git` file is missing, it adds the file and checks out everything again.
 *
 * Git tidies up after itself when a clone fails or is asked to stop, but not when it is killed,
 * which is the only way to stop it on Windows. Such a clone has no commit, branch, reflog or file,
 * and is deleted. Any other Git directory stays, as it may be older than the update. A repository
 * whose `.git` is a folder stays as it is: a person made it, as the clone of a submodule has a file.
 */
async function undoUnfinishedClones(folder: string, before: Set<string>, binary: string) {
  const entries = await loadWorkspace([folder], binary);
  const begun = entries.filter(
    (entry) => entry.initialized && entry.error === null && !before.has(entry.path)
  );
  await Promise.all(
    begun.map(async (entry) => {
      const child = gitClientFactory(entry.path, binary).getInstance();
      const link = path.join(entry.path, ".git");
      const directory = (await child.raw(["rev-parse", "--absolute-git-dir"])).replace(/\n$/, "");
      const [refs, kept, files, linked] = await Promise.all([
        child.raw(["for-each-ref", "--count=1"]),
        readdir(directory),
        readdir(entry.path),
        lstat(link)
      ]);
      // Git writes the index once every file is checked out.
      if (kept.includes("index") || !linked.isFile() || !/[\\/]modules[\\/]/.test(directory)) {
        return;
      }
      const empty =
        entry.head === null && refs === "" && !kept.includes("logs") && files.join() === ".git";
      // Windows can hold on to the files of a process for a moment after it has ended.
      const options = { recursive: true, force: true, maxRetries: 8, retryDelay: 50 };
      await rm(empty ? directory : path.join(directory, "index.lock"), options);
      await rm(link, options);
    })
  );
}

export async function runHistoryAction(
  git: SimpleGit,
  action: HistoryAction,
  binary: string
): Promise<RepositoryEffect> {
  switch (action.kind) {
    case "previewFileRestore": {
      const { plan } = action;
      const file = await sourceFile(git, plan.source, plan.sourcePath);
      if ((await fileSnapshot(git, plan.destination)) !== plan.snapshot) {
        throw new Error(l10n.t("The file changed. Preview the restore again."));
      }
      const destination = await checkedWorktreePath(git, plan.destination);
      return {
        kind: "restoreDiff",
        hash: file.hash,
        sourcePath: plan.sourcePath,
        destination,
        exists: await lstat(destination).then(
          () => true,
          () => false
        )
      };
    }
    case "viewRangeFile":
      return {
        kind: "diff",
        left: action.left === null ? null : await resolveCommit(git, action.left),
        right: action.right === null ? null : await resolveCommit(git, action.right),
        before: repoFile(action.before),
        after: repoFile(action.after)
      };
    case "viewCommitChanges": {
      const hash = await resolveCommit(git, action.hash);
      const { commitDetails: details } = await commitDetails(git, {
        commitHash: hash,
        dateType: "Author Date"
      });
      if (details === null) {
        throw new Error(l10n.t("Unable to read the changes of commit {0}.", abbrevCommit(hash)));
      }
      return {
        kind: "changes",
        title: l10n.t("Changes in {0}", abbrevCommit(hash)),
        // As one file's diff opens: the old path at the first parent beside the new path at the
        // commit. An added or deleted file compares with an empty side, which costs no Git run.
        files: details.fileChanges.map((change) => ({
          left: change.type === "A" ? null : `${hash}^`,
          right: change.type === "D" ? null : hash,
          before: change.oldFilePath,
          after: change.newFilePath
        }))
      };
    }
    case "viewRangeChanges": {
      const [base, right] = await Promise.all([
        resolveCommit(git, action.base),
        resolveCommit(git, action.right)
      ]);
      return {
        kind: "changes",
        title: `${abbrevCommit(base)} ↔ ${abbrevCommit(right)}`,
        // As the comparison opens each file: an added file has no left side, a deleted one no right.
        files: action.files.map((file) => ({
          left: file.status === "A" ? null : base,
          right: file.status === "D" ? null : right,
          before: repoFile(file.before),
          after: repoFile(file.after)
        }))
      };
    }
    case "viewHistoricalFile":
      return {
        kind: "historicalFile",
        hash: (await sourceFile(git, action.hash, action.path)).hash,
        path: repoFile(action.path)
      };
    case "viewLineChanges": {
      const span = lineSpan(action);
      if (span === null) {
        throw new Error(l10n.t("Choose a range of lines in a file."));
      }
      return {
        kind: "document",
        text: await lineChanges(git, action.hash, action.path, span, action.revision)
      };
    }
    case "recoverBranch":
      await requireBranchName(git, action.name);
      await git.raw(["branch", "--no-track", action.name, await resolveCommit(git, action.hash)]);
      return;
    case "submodule": {
      await requireIdle(git);
      const selected = (await submoduleLinks(git)).find((item) => item.path === action.path);
      if (!selected || selected.recorded !== action.recorded) {
        throw new Error(
          l10n.t("The recorded submodule revision changed. Refresh the workspace overview.")
        );
      }
      repoFile(selected.path);
      if (action.operation === "sync") {
        await runGit(git, ["submodule", "sync", "--recursive", "--", selected.path], binary);
        return;
      }
      const root = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
      const folder = path.join(root, selected.path);
      const children = (await loadWorkspace([folder], binary)).filter((entry) => entry.initialized);
      await Promise.all(
        children.map(async (entry) => {
          const child = gitClientFactory(entry.path, binary).getInstance();
          await requireIdle(child);
          await requireNoWorkOnDetachedHead(child, entry);
        })
      );
      await protectFromInitializing(git, root, selected.path, selected.recorded, binary);
      const args = ["submodule", "update", "--init", "--recursive", "--checkout"];
      try {
        await runGit(git, [...args, "--", selected.path], binary, gitEnvironment(), true);
      } catch (error) {
        const before = new Set(children.map((entry) => entry.path));
        await undoUnfinishedClones(folder, before, binary).catch(() => {});
        throw error;
      }
      return;
    }
    case "restoreFile": {
      await requireIdle(git);
      const { plan } = action;
      const file = await sourceFile(git, plan.source, plan.sourcePath);
      if ((await fileSnapshot(git, plan.destination)) !== plan.snapshot) {
        throw new Error(
          l10n.t("The file or its staged version changed. Preview the restore again.")
        );
      }
      const backup = await backupFile(git, plan.destination, file);
      const directory = await mkdtemp(path.join(os.tmpdir(), "branchwise-restore-"));
      const env = { ...gitEnvironment(), GIT_INDEX_FILE: path.join(directory, "index") };
      try {
        // A private index lets Git apply file modes, symlinks and checkout filters
        // to a renamed destination without changing the user's staged content.
        await runGit(git, ["read-tree", "--empty"], binary, env);
        await runGit(
          git,
          [
            "update-index",
            "--add",
            "--cacheinfo",
            file.mode,
            file.blob,
            repoFile(plan.destination)
          ],
          binary,
          env
        );
        await runGit(
          git,
          ["checkout-index", "--force", "--", repoFile(plan.destination)],
          binary,
          env
        );
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
      return {
        kind: "restored",
        backup: backup && {
          ...backup,
          path: repoFile(plan.destination),
          after: await fileSnapshot(git, plan.destination, false)
        }
      };
    }
    case "undoRestore": {
      await requireIdle(git);
      const { backup } = action;
      // Staging the file since then does not matter: Undo writes the file alone.
      if ((await fileSnapshot(git, backup.path, false)) !== backup.after) {
        throw new Error(
          l10n.t(
            "The file changed after the restore, so Undo would lose those changes. Its previous contents are Git object {0}.",
            backup.blob
          )
        );
      }
      const destination = await checkedWorktreePath(git, backup.path);
      const content = await readBlob(git, backup.blob);
      await rm(destination, { force: true });
      if (backup.symlink) {
        await symlink(content.toString(), destination);
      } else {
        await writeFile(destination, content, { mode: backup.mode & 0o777 });
        await chmod(destination, backup.mode & 0o777);
      }
      return;
    }
    case "fixup": {
      await requireIdle(git);
      const current = await loadStagedPlan(git, action.plan.target);
      if (current.head !== action.plan.head || current.tree !== action.plan.tree) {
        throw new Error(
          l10n.t("HEAD or the staged changes changed. Preview the fixup commit again.")
        );
      }
      await runGit(git, ["commit", "--fixup=" + current.target], binary);
      return;
    }
    case "batch": {
      await requireIdle(git);
      await requireCurrentBranch(git, action.plan.branch, action.plan.head);
      if (!(await git.status()).isClean()) {
        throw new Error(l10n.t("Commit or stash your changes before applying commits."));
      }
      const current = await loadBatchPlan(
        git,
        action.plan.entries.map((entry) => entry.hash)
      );
      const merges = current.entries.filter((entry) => entry.parentHashes.length > 1);
      // Git applies the mainline to every commit, and refuses one with a single parent for any
      // mainline but the first. Checked here, since Git finds out only on reaching that commit,
      // with those before it applied.
      if (
        merges.length > 0 &&
        (!Number.isSafeInteger(action.mainline) ||
          action.mainline < 1 ||
          current.entries.some(
            (entry) => entry.parentHashes.length > 0 && entry.parentHashes.length < action.mainline
          ))
      ) {
        throw new Error(l10n.t("Choose a valid mainline parent for the selected merge commits."));
      }
      await protectFromChanges(
        git,
        current.entries.map(({ hash, parentHashes }) =>
          parentHashes.length > 1 ? [hash, parentHashes[action.mainline - 1]!] : [hash]
        ),
        action.operation === "revert" ? "revert" : "apply"
      );
      await withRecoveryEditor(
        git,
        [
          action.operation,
          "--no-edit",
          ...(merges.length > 0 ? ["--mainline", String(action.mainline)] : []),
          ...current.entries.map((entry) => entry.hash)
        ],
        binary
      );
      return;
    }
  }
}
