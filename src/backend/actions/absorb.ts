import { copyFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as l10n from "@vscode/l10n";

import { createPrivateIndex, signingOptions } from "@/backend/actions/privateIndex";
import { requireIdle } from "@/backend/actions/rebase";
import type { GitClient } from "@/backend/gitClient";
import { analyzeAbsorb, type StagedHunk } from "@/backend/queries/absorb";
import type { AbsorbPlan } from "@/backend/types";
import { gitEnvironment } from "@/backend/utils/gitProcess";
import { runGit, runGitWithInput } from "@/backend/utils/runGit";
import { requireCurrentBranch } from "@/backend/utils/validation";

/** The parts of a plan that say what the absorb does, without what may change around it. */
function intent(plan: AbsorbPlan) {
  const { branch, head, staged, targets, left, base } = plan;
  return JSON.stringify([branch, head, staged, targets, left, base]);
}

/**
 * Commit each group of staged hunks as `fixup! <subject>` of the commit that last changed their
 * lines, or `fixup! <ID>` where the subject is not that commit's alone, oldest target first, and
 * leave the rest staged. The commits are built in a private
 * index from HEAD, so the work tree and the real index are never touched: once HEAD moves to the
 * last fixup, what the index holds beyond it is exactly the hunks left over. Before HEAD moves,
 * the fixups plus the left-over changes must rebuild the staged tree exactly; if anything differs
 * or moved meanwhile, the absorb stops with nothing changed.
 */
export async function absorbStaged(git: GitClient, expected: AbsorbPlan) {
  await requireIdle(git);
  await requireCurrentBranch(git, expected.branch, expected.head);
  const { plan, files, whole, names } = await analyzeAbsorb(git);
  if (intent(plan) !== intent(expected)) {
    throw new Error(l10n.t("The staged changes changed. Review them again."));
  }
  if (plan.targets.length === 0) {
    throw new Error(l10n.t("None of the staged changes can be absorbed."));
  }
  const top = (await git.raw(["rev-parse", "--show-toplevel"])).replace(/\n$/, "");
  const realIndex = path.resolve(
    top,
    (await git.raw(["rev-parse", "--git-path", "index"])).replace(/\n$/, "")
  );
  const signing = await signingOptions(git);
  const directory = await mkdtemp(path.join(os.tmpdir(), "branchwise-absorb-"));
  /** The tree the real index holds, read from a copy so that not even its cache changes. */
  const stagedTree = async () => {
    const copy = path.join(directory, "staged");
    await copyFile(realIndex, copy);
    return (
      await runGit(git, ["write-tree"], { env: { ...gitEnvironment(), GIT_INDEX_FILE: copy } })
    ).trim();
  };
  try {
    const staged = await stagedTree();
    const index = await createPrivateIndex<StagedHunk>(git, directory, plan.head);
    /** The staged hunks that go into `target`, or stay when it is null. */
    const hunksFor = (target: string | null) =>
      files.map((file) => ({
        file,
        hunks: new Set(file.hunks.filter((hunk) => hunk.target === target))
      }));
    /** Commit the target's hunks on top of `parent`. */
    const fixup = async (target: AbsorbPlan["targets"][number], parent: string) => {
      const tree = await index.add(hunksFor(target.hash));
      const message = Buffer.from(`fixup! ${names.get(target.hash) ?? target.subject}\n`);
      const commit = await runGitWithInput(
        git,
        [
          // The message is UTF-8 whatever encoding the setting names for the user's own commits.
          "-c",
          "i18n.commitEncoding=UTF-8",
          "commit-tree",
          ...signing,
          tree,
          "-p",
          parent
        ],
        message,
        gitEnvironment()
      );
      return commit.trim();
    };
    let parent = plan.head;
    for (const target of plan.targets) {
      // Each fixup is built on the one before it.
      // eslint-disable-next-line no-await-in-loop
      parent = await fixup(target, parent);
    }

    // The left-over hunks and whole files on top of the last fixup must give the staged tree.
    const rebuilt = await index.add([
      ...whole.map((entry) => ({ whole: entry })),
      ...hunksFor(null)
    ]);
    if (rebuilt !== staged) {
      throw new Error(
        l10n.t(
          "The fixup commits and the changes left staged would not add up to the staged changes, so nothing was changed."
        )
      );
    }
    await requireCurrentBranch(git, plan.branch, plan.head);
    if ((await stagedTree()) !== staged) {
      throw new Error(l10n.t("The staged changes changed. Review them again."));
    }
    // Only if HEAD is still where the plan began, so a commit made meanwhile is never lost.
    await runGit(git, [
      "update-ref",
      "-m",
      "absorb: fixup commits for staged changes",
      "HEAD",
      parent,
      plan.head
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
