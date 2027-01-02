import * as l10n from "@vscode/l10n";

import { writeUpstream } from "@/backend/actions/branch";
import { requireIdle } from "@/backend/actions/rebase";
import { fetchRemote } from "@/backend/actions/remote";
import type { GitClient } from "@/backend/gitClient";
import { loadBisect } from "@/backend/queries/bisect";
import { loadOperation } from "@/backend/queries/repository";
import {
  loadCleanupPlan,
  loadFastForwardPlan,
  loadSubmodulePlan,
  loadSyncTips
} from "@/backend/queries/workflows";
import type { WorkflowAction } from "@/backend/types";
import { gitEnvironment } from "@/backend/utils/gitProcess";
import { readGitCode, runGit } from "@/backend/utils/runGit";
import { hasTrackedChanges, readStatus } from "@/backend/utils/status";
import {
  protectFromChanges,
  protectSubmodules,
  protectUntrackedFiles
} from "@/backend/utils/untracked";
import { requireCurrentBranch, resolveCommit } from "@/backend/utils/validation";

/** The first `completed` branches of a reviewed batch were written before Git stopped. */
export class BranchBatchError extends Error {
  constructor(
    readonly completed: number,
    message: string,
    options: ErrorOptions
  ) {
    super(message, options);
  }
}

/** A nonempty selection from the current plan. Consume each name once to reject duplicates. */
function matchesPlan<T extends { name: string }>(
  reviewed: T[],
  current: T[],
  matches: (selected: T, available: T) => boolean
) {
  const available = new Map(current.map((branch) => [branch.name, branch]));
  return (
    reviewed.length > 0 &&
    reviewed.every((branch) => {
      const candidate = available.get(branch.name);
      available.delete(branch.name);
      return candidate !== undefined && matches(branch, candidate);
    })
  );
}

/** Refuse while there are uncommitted changes, to `tracked` files alone or to `all` files. */
async function requireClean(git: GitClient, files: "all" | "tracked" = "all") {
  const status = await readStatus(git);
  if (files === "tracked" ? hasTrackedChanges(status) : status.files.length > 0) {
    throw new Error(l10n.t("Commit or stash your changes before changing revisions."));
  }
}

export async function runWorkflowAction(git: GitClient, action: WorkflowAction): Promise<void> {
  switch (action.kind) {
    case "fetch":
      await fetchRemote(git, { remote: action.remote, prune: false });
      return;
    case "submodulePointer": {
      await requireIdle(git);
      const current = await loadSubmodulePlan(git, action.plan.path);
      if (JSON.stringify(current) !== JSON.stringify(action.plan)) {
        throw new Error(
          l10n.t("The submodule or parent revision changed. Review its pointer again.")
        );
      }
      const target = action.operation === "stage" ? current.head : current.committed;
      if (target === null) {
        await git.raw(["update-index", "--force-remove", "--", current.path]);
      } else {
        await git.raw(["update-index", "--add", "--cacheinfo", "160000", target, current.path]);
      }
      return;
    }
    case "sync": {
      const { plan } = action;
      const current = await loadSyncTips(git, plan.branch, plan.followsUpstream ? undefined : plan);
      if (
        current.remote !== plan.remote ||
        current.remoteBranch !== plan.remoteBranch ||
        current.local !== plan.local ||
        current.remoteHead !== plan.remoteHead
      ) {
        throw new Error(l10n.t("The local or fetched remote branch changed. Refresh the preview."));
      }
      if (action.operation === "pull") {
        await requireIdle(git);
        await requireCurrentBranch(git, plan.branch, plan.local);
        await requireClean(git, "tracked");
        if (
          !current.remoteHead ||
          (
            await readGitCode(
              git,
              ["merge-base", "--is-ancestor", current.local, current.remoteHead],
              [0, 1]
            )
          ).code !== 0
        ) {
          throw new Error(
            l10n.t(
              "This branch cannot be fast-forwarded. Inspect its incoming and outgoing commits."
            )
          );
        }
        await protectSubmodules(git, current.remoteHead);
        // Merge the reviewed commit. A second fetch must not silently expand the plan.
        await git.raw([
          "merge",
          "--ff-only",
          "--no-overwrite-ignore",
          "--no-autostash",
          current.remoteHead
        ]);
      } else {
        if (action.force && !plan.remoteHead) {
          throw new Error(
            l10n.t("Fetch and inspect the remote branch before a force-with-lease push.")
          );
        }
        // An object ID fixes the exact source even if another Git client moves the branch.
        await runGit(git, [
          "push",
          ...(action.force
            ? [`--force-with-lease=refs/heads/${plan.remoteBranch}:${plan.remoteHead}`]
            : []),
          "--",
          plan.remote,
          `${plan.local}:refs/heads/${plan.remoteBranch}`
        ]);
        if (action.setUpstream) {
          await git
            .raw([
              "branch",
              // In full, since a tag or a local branch can have the same short name.
              `--set-upstream-to=refs/remotes/${plan.remote}/${plan.remoteBranch}`,
              "--",
              plan.branch
            ])
            .catch(() => writeUpstream(git, plan.branch, plan.remote, plan.remoteBranch));
        }
      }
      return;
    }
    case "cleanup": {
      await requireIdle(git);
      const current = await loadCleanupPlan(git);
      if (
        current.base !== action.plan.base ||
        !matchesPlan(action.plan.branches, current.branches, (a, b) => a.hash === b.hash)
      ) {
        throw new Error(
          l10n.t("The branch cleanup plan changed. Review the merged branches again.")
        );
      }
      let deleted = 0;
      try {
        for (const branch of action.plan.branches) {
          // Compare-and-delete refuses a branch moved by another Git client.
          // eslint-disable-next-line no-await-in-loop
          await git.raw(["update-ref", "-d", `refs/heads/${branch.name}`, branch.hash]);
          deleted++;
          // Match git branch -d's cleanup of the deleted branch's configuration.
          // eslint-disable-next-line no-await-in-loop
          await git
            .raw(["config", "--local", "--remove-section", `branch.${branch.name}`])
            .catch(() => {});
        }
      } catch (error) {
        throw new BranchBatchError(
          deleted,
          l10n.t(
            "Deleted {0} branches before stopping: {1}",
            deleted,
            error instanceof Error ? error.message : String(error)
          ),
          { cause: error }
        );
      }
      return;
    }
    case "fastForward": {
      await requireIdle(git);
      const current = await loadFastForwardPlan(git);
      const reviewed = action.branches;
      if (
        !matchesPlan(
          reviewed,
          current.branches,
          (a, b) => a.from === b.from && a.to === b.to && a.current === b.current
        )
      ) {
        throw new Error(
          l10n.t("The branches or their upstreams changed. Review the fast-forwards again.")
        );
      }
      // The checked-out branch moves by merging, which needs it and the tracked files unchanged.
      const checkedOut = reviewed.find((branch) => branch.current);
      if (checkedOut !== undefined) {
        await requireCurrentBranch(git, checkedOut.name, checkedOut.from);
        await requireClean(git, "tracked");
      }
      let moved = 0;
      try {
        for (const branch of reviewed) {
          if (branch.current) {
            // eslint-disable-next-line no-await-in-loop
            await protectSubmodules(git, branch.to);
            // eslint-disable-next-line no-await-in-loop
            await git.raw([
              "merge",
              "--ff-only",
              "--no-overwrite-ignore",
              "--no-autostash",
              branch.to
            ]);
          } else {
            // Compare-and-swap: a branch another Git client moved meanwhile is left alone.
            // eslint-disable-next-line no-await-in-loop
            await git.raw([
              "update-ref",
              "-m",
              `branchwise: fast-forward to ${branch.upstream}`,
              `refs/heads/${branch.name}`,
              branch.to,
              branch.from
            ]);
          }
          moved++;
        }
      } catch (error) {
        throw new BranchBatchError(
          moved,
          l10n.t(
            "Fast-forwarded {0} branches before stopping: {1}",
            moved,
            error instanceof Error ? error.message : String(error)
          ),
          { cause: error }
        );
      }
      return;
    }
    case "bisectStart": {
      await requireIdle(git);
      await requireClean(git);
      const [head, good, bad] = await Promise.all([
        resolveCommit(git, "HEAD"),
        resolveCommit(git, action.good),
        resolveCommit(git, action.bad)
      ]);
      if (head !== action.expectedHead) {
        throw new Error(l10n.t("The checkout changed. Review the bisect range again."));
      }
      if (good === bad) {
        throw new Error(l10n.t("Choose different good and bad commits."));
      }
      // The bisect may check out any commit of the range, and files that all of them have.
      await protectUntrackedFiles(git, [bad]);
      const range = await git.raw(["rev-list", bad, `^${good}`, "--"]);
      await protectFromChanges(
        git,
        range
          .split("\n")
          .filter(Boolean)
          .map((commit) => [commit]),
        "visit"
      );
      await runGit(git, ["bisect", "start", bad, good, "--"], {
        env: { ...gitEnvironment(), LC_ALL: "C" }
      });
      return;
    }
    case "bisectMark": {
      const current = await loadBisect(git);
      if (!current || current.id !== action.state.id) {
        throw new Error(l10n.t("The bisect session changed. Refresh its status."));
      }
      if ((await loadOperation(git)) !== null) {
        throw new Error(l10n.t("Finish the Git operation in progress before continuing bisect."));
      }
      await requireClean(git);
      if (action.mark !== "reset" && (current.firstBad || current.ambiguous)) {
        throw new Error(
          l10n.t("This bisect is complete. Reset it to return to the original checkout.")
        );
      }
      const mark =
        action.mark === "good" || action.mark === "bad" ? current.terms[action.mark] : action.mark;
      try {
        await runGit(git, ["bisect", mark], { env: { ...gitEnvironment(), LC_ALL: "C" } });
      } catch (error) {
        if (!(await loadBisect(git))?.ambiguous) {
          throw error;
        }
      }
      return;
    }
  }
}
