import type { GitClient } from "@/backend/gitClient";

/**
 * The settings whose keys match `pattern`, each with its values in the order Git reads them: the
 * last one counts where a setting has one value. Git gives the section and the name of a setting in
 * lower case, and a subsection, such as a remote or a branch, as it is written. `scope` limits
 * the read to the repository's own file.
 */
export async function readConfig(git: GitClient, pattern: string, scope?: "--local") {
  const args = ["config", ...(scope === undefined ? [] : [scope]), "--null", "--get-regexp"];
  const output = await git.raw([...args, pattern]).catch(() => "");
  const settings = new Map<string, string[]>();
  for (const entry of output.split("\0")) {
    // The key, then a line break and the value; a key set without a value has neither.
    const [key = "", value = ""] = entry.split(/\n(.*)/s);
    if (key !== "") {
      settings.set(key, [...(settings.get(key) ?? []), value]);
    }
  }
  return settings;
}

/** The names of the configured remotes, as `git remote` lists them. */
export async function remoteNames(git: GitClient): Promise<string[]> {
  return (await git.raw(["remote"])).split("\n").filter(Boolean);
}
