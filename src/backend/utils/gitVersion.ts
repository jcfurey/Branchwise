import type { GitClient } from "@/backend/gitClient";

/** Each Git executable's version as `[major, minor]`, asked once per executable. */
const versions = new Map<string, Promise<[number, number]>>();

async function gitVersion(git: GitClient): Promise<[number, number]> {
  const { gitPath } = git;
  const pending = versions.get(gitPath);
  if (pending !== undefined) {
    try {
      return await pending;
    } catch {
      // Another request's check failed, perhaps because that request was cancelled.
    }
  }
  const version = git.raw(["--version"]).then((output): [number, number] => {
    const [major = 0, minor = 0] = (output.match(/(\d+)\.(\d+)/)?.slice(1) ?? []).map(Number);
    return [major, minor];
  });
  versions.set(gitPath, version);
  // A check that failed is tried again next time.
  version.catch(() => {
    if (versions.get(gitPath) === version) {
      versions.delete(gitPath);
    }
  });
  return version;
}

/** Whether the client's Git is at least `major.minor`, for features newer Gits brought. */
export async function gitVersionAtLeast(git: GitClient, major: number, minor: number) {
  const [actualMajor, actualMinor] = await gitVersion(git);
  return actualMajor > major || (actualMajor === major && actualMinor >= minor);
}
