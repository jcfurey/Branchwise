/**
 * The remote a remote-tracking branch, named as `origin/topic`, belongs to. Remote names can
 * contain slashes, so the longest configured name wins.
 */
export function remoteForRef(name: string, remotes: readonly string[]): string {
  return (
    remotes
      .filter((remote) => name.startsWith(remote + "/"))
      .toSorted((a, b) => b.length - a.length)[0] ??
    name.split("/")[0] ??
    name
  );
}
