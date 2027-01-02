import type { GitClient } from "@/backend/gitClient";

/**
 * Short names of the branches under `refs/heads/` or `refs/remotes/`. Unlike `git branch`, the
 * output is neither localized nor colored, and it never includes a detached HEAD, an operation in
 * progress, or a symbolic ref such as `origin/HEAD`.
 */
export async function refNames(git: GitClient, namespace: "refs/heads/" | "refs/remotes/") {
  const output = await git.raw([
    "for-each-ref",
    "--format=%(if)%(symref)%(then)%(else)%(refname)%(end)",
    namespace
  ]);
  return output
    .split("\n")
    .filter((ref) => ref.startsWith(namespace))
    .map((ref) => ref.slice(namespace.length));
}

/** The local branch name, including an unborn branch, or an empty string for detached HEAD. */
export async function headBranchName(git: GitClient) {
  const ref = (await git.raw(["symbolic-ref", "--quiet", "HEAD"])).trim();
  return ref.startsWith("refs/heads/") ? ref.slice("refs/heads/".length) : "";
}
