import type { GitClient } from "@/backend/gitClient";
import type { RemoteSettings } from "@/backend/types";
import { readConfig, remoteNames } from "@/backend/utils/config";

/** The remotes, and where `branchName`, when one is given, pulls from and pushes to. */
export async function loadRemotes(
  git: GitClient,
  branchName: string | null
): Promise<RemoteSettings> {
  const [names, settings] = await Promise.all([
    remoteNames(git),
    readConfig(git, "^(remote\\.pushdefault|branch\\..*\\.(remote|merge|pushremote))$")
  ]);
  const remotes = names.toSorted();
  const last = (key: string) => settings.get(key)?.at(-1) ?? null;
  const pushDefault = last("remote.pushdefault");
  if (branchName === null) {
    return { remotes, upstream: null, pushRemote: pushDefault };
  }
  const remote = last(`branch.${branchName}.remote`);
  const merge = last(`branch.${branchName}.merge`);
  const upstream =
    remote !== null && merge?.startsWith("refs/heads/")
      ? { remote, branchName: merge.slice("refs/heads/".length) }
      : null;
  return {
    remotes,
    upstream,
    pushRemote: last(`branch.${branchName}.pushremote`) ?? pushDefault ?? upstream?.remote ?? null
  };
}
