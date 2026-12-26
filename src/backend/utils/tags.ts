import type { SimpleGit } from "simple-git";

import { gitFolderOf } from "@/backend/gitClient";
import type { RefDetails } from "@/backend/types";
import { readGitWithInput } from "@/backend/utils/runGit";

/**
 * The commit that each of `refs` leads to, by full ref name; a ref that leads to a tree or a file
 * is left out. Git before 2.44 follows an annotated tag only once in the `*` fields of
 * `for-each-ref`, so for a tag of another tag they describe that tag and not the commit. Callers
 * ask here about just those tags, which are rare, and no process starts when there are none.
 */
export async function nestedTagCommits(
  git: SimpleGit,
  refs: string[]
): Promise<Map<string, string>> {
  const commits = new Map<string, string>();
  if (refs.length === 0) {
    return commits;
  }
  const output = await readGitWithInput(
    git,
    ["cat-file", "--batch-check=%(objectname)"],
    refs.map((ref) => `${ref}^{commit}\n`).join(""),
    { cwd: gitFolderOf(git) }
  );
  // One line for each ref, in order: the commit, or the name asked for and `missing`.
  const lines = output.split("\n");
  refs.forEach((ref, index) => {
    const commit = lines[index] ?? "";
    if (/^[0-9a-f]+$/.test(commit)) {
      commits.set(ref, commit);
    }
  });
  return commits;
}

/**
 * The tags `for-each-ref` lists with `options`, each with its commit: an annotated tag reports
 * the commit it leads to, and a lightweight one is the commit.
 */
export async function listTags(git: SimpleGit, ...options: string[]): Promise<RefDetails[]> {
  const output = await git.raw([
    "for-each-ref",
    ...options,
    "--format=%(refname)%00%(objectname)%00%(*objecttype)%00%(*objectname)",
    "refs/tags/"
  ]);
  const tags = output
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", object = "", kind = "", target = ""] = line.split("\0");
      return { ref, hash: target || object, nested: kind === "tag" };
    });
  const nested = await nestedTagCommits(
    git,
    tags.filter((tag) => tag.nested).map((tag) => tag.ref)
  );
  return tags.map(({ ref, hash }) => ({
    name: ref.slice("refs/tags/".length),
    hash: nested.get(ref) ?? hash
  }));
}
