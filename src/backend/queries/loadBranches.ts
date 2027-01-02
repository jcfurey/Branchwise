import type { GitClient } from "@/backend/gitClient";
import type { BranchesRequest, BranchList } from "@/backend/types";
import { remoteVisibility } from "@/backend/utils/remoteVisibility";

/**
 * The branch list of the dropdown and filter: the checked-out branch first, then the other local
 * branches, then the visible remote-tracking branches as `remotes/<remote>/<branch>`, each group
 * in Git's ref-name order whatever `branch.sort` says. Symbolic refs are left out. A HEAD that is
 * detached or unborn gives a null `head`; a failed read rejects.
 */
export async function loadBranches(git: GitClient, input: BranchesRequest): Promise<BranchList> {
  const [listed, { excluded }] = await Promise.all([
    // The graph asks for its commits once this list is there, so one process answers it all.
    git.raw([
      "for-each-ref",
      "--format=%(HEAD)%00%(refname)%00%(symref)",
      "refs/heads/",
      ...(input.showRemoteBranches ? ["refs/remotes/"] : [])
    ]),
    // The graph hides the same refs, so the list and the graph agree.
    remoteVisibility(git, input)
  ]);
  let head: string | null = null;
  const local: string[] = [];
  const visibleRemote: string[] = [];
  for (const line of listed.split("\n")) {
    const [mark, ref = "", symref] = line.split("\0");
    if (symref !== "") {
      continue;
    }
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      local.push(name);
      if (mark === "*") {
        head = name;
      }
    } else if (!excluded.has(ref.slice("refs/remotes/".length))) {
      visibleRemote.push(ref.slice("refs/".length));
    }
  }
  // A local branch named `remotes/<name>` reads the same as a remote-tracking entry; list it once.
  const branches = new Set(head === null ? [] : [head]);
  for (const name of [...local, ...visibleRemote]) {
    branches.add(name);
  }
  return { branches: [...branches], head };
}
