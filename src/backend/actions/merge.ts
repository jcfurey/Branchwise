import * as l10n from "@vscode/l10n";

import type { GitClient } from "@/backend/gitClient";
import type { ActionPayload } from "@/backend/types";
import { runGit } from "@/backend/utils/runGit";
import { protectUntrackedFiles } from "@/backend/utils/untracked";
import { resolveCommit } from "@/backend/utils/validation";

/** Whether `MERGE_HEAD` exists. A check that fails, for example once cancelled, counts as no. */
async function mergeInProgress(git: GitClient) {
  const head = await git.raw(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).catch(() => "");
  return head.trim() !== "";
}

/**
 * Merge `revision` into the checked-out branch. Git's messages may be translated, so a merge that
 * this call left stopped is recognised by `MERGE_HEAD` alone. When one was already in progress,
 * Git refuses to start, and its own message is the better explanation.
 */
async function merge(git: GitClient, revision: string, createNewCommit: boolean) {
  const alreadyMerging = await mergeInProgress(git);
  // Git honours --no-overwrite-ignore for fast-forwards. A real merge can
  // still replace an ignored path, so check the incoming tree as well.
  await protectUntrackedFiles(git, [await resolveCommit(git, revision)], "merge");
  const args = [
    "merge",
    "--no-overwrite-ignore",
    ...(createNewCommit ? ["--no-ff"] : []),
    "--no-edit",
    "--end-of-options"
  ];
  try {
    await runGit(git, [...args, revision]);
  } catch (error) {
    if (!alreadyMerging && (await mergeInProgress(git))) {
      throw new Error(
        l10n.t(
          "The merge stopped on conflicts. Resolve and stage the conflicted files, then continue or abort the merge from the status strip."
        ),
        { cause: error }
      );
    }
    throw error;
  }
}

/**
 * Merge a local branch. Its short name gives the nicer message "Merge branch 'feature'", but only
 * when Git resolves that name to the branch rather than, say, a tag of the same name.
 */
export async function mergeBranch(git: GitClient, input: ActionPayload<"mergeBranch">) {
  const fullRef = `refs/heads/${input.branchName}`;
  const resolved = await git
    .raw([
      "rev-parse",
      "--verify",
      "--quiet",
      "--symbolic-full-name",
      "--end-of-options",
      input.branchName
    ])
    .catch(() => "");
  const revision = resolved.trim() === fullRef ? input.branchName : fullRef;
  await merge(git, revision, input.createNewCommit);
}

export async function mergeCommit(git: GitClient, input: ActionPayload<"mergeCommit">) {
  await merge(git, input.commitHash, input.createNewCommit);
}
