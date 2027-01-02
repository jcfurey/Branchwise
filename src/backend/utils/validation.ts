import * as l10n from "@vscode/l10n";

import type { GitClient } from "@/backend/gitClient";
import { remoteNames } from "@/backend/utils/config";

export async function requireRemote(git: GitClient, remote: string) {
  if (!(await remoteNames(git)).includes(remote)) {
    throw new Error(l10n.t("Remote '{0}' is not configured for this repository.", remote));
  }
}

/**
 * Whether Git accepts `ref` as a full ref name. `check-ref-format` reports an invalid name only
 * through its exit status, which `raw` passes over when standard error is empty, so ask for
 * `--normalize`, which prints the name only when it is valid. A name that Git would rewrite,
 * such as `a//b`, is refused too.
 */
async function isValidRef(git: GitClient, ref: string) {
  const normalized = await git.raw(["check-ref-format", "--normalize", ref]).catch(() => "");
  return normalized.replace(/\n$/, "") === ref;
}

/** Throw `message` unless `name` is a valid ref below `namespace`, such as `refs/heads/`. */
export async function requireRefName(
  git: GitClient,
  namespace: string,
  name: string,
  message: string
) {
  if (!name || name.startsWith("-") || !(await isValidRef(git, namespace + name))) {
    throw new Error(message);
  }
}

export async function requireBranchName(git: GitClient, branch: string) {
  // `git branch` also refuses the name HEAD.
  await requireRefName(
    git,
    "refs/heads/",
    branch === "HEAD" ? "" : branch,
    l10n.t("Enter a valid branch name.")
  );
}

export async function requireTagName(git: GitClient, tag: string) {
  await requireRefName(git, "refs/tags/", tag, l10n.t("Enter a valid tag name."));
}

export async function resolveCommit(git: GitClient, ref: string) {
  return (await git.raw(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`])).trim();
}

/** The fetched tip to show before confirming a remote branch operation. */
export async function remoteBranchLease(git: GitClient, remote: string, branch: string) {
  await requireRemote(git, remote);
  await requireBranchName(git, branch);
  const hash = await resolveCommit(git, `refs/remotes/${remote}/${branch}`).catch(() => "");
  if (!hash) {
    throw new Error(l10n.t("Fetch {0} and review branch {1} before continuing.", remote, branch));
  }
  return hash;
}

export async function requireRemoteBranchLease(
  git: GitClient,
  remote: string,
  branch: string,
  reviewed: string
) {
  if ((await remoteBranchLease(git, remote, branch)) !== reviewed) {
    throw new Error(l10n.t("The local or fetched remote branch changed. Refresh the preview."));
  }
}

export async function requireCurrentBranch(git: GitClient, branch: string, expectedHead?: string) {
  await requireBranchName(git, branch);
  const head = (await git.raw(["symbolic-ref", "--quiet", "HEAD"])).trim();
  if (head !== `refs/heads/${branch}`) {
    throw new Error(l10n.t("Check out branch '{0}' before running this operation.", branch));
  }
  if (expectedHead !== undefined && (await resolveCommit(git, "HEAD")) !== expectedHead) {
    throw new Error(l10n.t("The branch changed. Refresh the graph and try again."));
  }
}

export async function splitRemoteRef(git: GitClient, ref: string) {
  const remote = (await remoteNames(git))
    .filter((name) => ref.startsWith(name + "/"))
    .toSorted((a, b) => b.length - a.length)[0];
  if (remote === undefined) {
    throw new Error(l10n.t("The remote for '{0}' is no longer configured.", ref));
  }
  const branch = ref.slice(remote.length + 1);
  await requireBranchName(git, branch);
  return { remote, branch };
}
