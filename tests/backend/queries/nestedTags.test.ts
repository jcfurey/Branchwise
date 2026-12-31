import { expect, it, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { loadContainingRefs } from "@/backend/queries/containingRefs";
import { loadHistory } from "@/backend/queries/history";
import { loadCommits } from "@/backend/queries/loadCommits";
import { loadRefTargets } from "@/backend/queries/refTargets";
import { loadRepositoryState } from "@/backend/queries/repository";
import * as runGit from "@/backend/utils/runGit";

import { freshRepo, git, gitOutput } from "@tests/backend/helpers";

// Git before 2.44 follows an annotated tag once in the `*` fields of `for-each-ref`, so a tag of
// a tag described the inner tag there.

vi.mock(import("@/backend/utils/runGit"), { spy: true });

/** `v1` tags the commit, `v1-signed` tags `v1`, and `v1-again` tags `v1-signed`. */
const repo = freshRepo((dir) => {
  git(["tag", "-a", "v1", "-m", "one"], dir);
  git(["tag", "-a", "v1-signed", "-m", "signed", "v1"], dir);
  git(["tag", "-a", "v1-again", "-m", "again", "v1-signed"], dir);
});

const client = () => createGit(repo(), "git");
const head = () => gitOutput(["rev-parse", "HEAD"], repo());
const ALL = ["v1", "v1-again", "v1-signed"];

it("gives a tag of a tag its commit wherever tags are listed", async () => {
  const hash = head();
  const graph = await loadCommits(client(), {
    branchName: "",
    maxCommits: 10,
    showRemoteBranches: true,
    hard: false,
    dateType: "Author Date",
    showUncommittedChanges: false
  });
  const labels = graph.commits[0]!.refs.filter((ref) => ref.type === "tag");
  expect(labels.map((ref) => ref.name).toSorted()).toEqual(ALL);

  const { tags } = await loadRepositoryState(client());
  expect(tags).toEqual(ALL.map((name) => ({ name, hash })));

  const targets = (await loadRefTargets(client())).filter((target) => target.type === "tag");
  expect(targets.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual(
    ALL.map((name) => ({ type: "tag", name, hash, subject: "init" }))
  );

  const refs = await loadContainingRefs(client(), hash, { showRemoteBranches: true });
  expect(refs.tags.toSorted((a, b) => a.name.localeCompare(b.name))).toEqual(
    ALL.map((name) => ({ name, hash }))
  );

  const found = await loadHistory(
    client(),
    {
      text: "",
      author: "",
      since: "",
      until: "",
      path: "",
      revision: "",
      follow: false,
      tag: "again"
    },
    0
  );
  expect(found.entries.map((entry) => entry.hash)).toEqual([hash]);
});

it("leaves a tag of a tag of a tree out of Go to, and gives the state no commit for it", async () => {
  const tree = gitOutput(["rev-parse", "HEAD^{tree}"], repo());
  git(["tag", "-a", "tree", "-m", "tree", tree], repo());
  git(["tag", "-a", "tree-again", "-m", "again", "tree"], repo());
  const names = (await loadRefTargets(client())).map((target) => target.name);
  expect(names.toSorted()).toEqual(["main", ...ALL]);
  const { tags } = await loadRepositoryState(client());
  expect(tags.map((tag) => tag.name)).toEqual(["tree", "tree-again", ...ALL]);
  expect(tags.map((tag) => tag.hash).filter((hash) => hash === head())).toHaveLength(3);
});

it("starts no further process where no tag names another tag", async () => {
  git(["tag", "-d", "v1-signed", "v1-again"], repo());
  const read = vi.mocked(runGit.readGitWithInput).mockClear();
  const { tags } = await loadRepositoryState(client());
  expect(tags).toEqual([{ name: "v1", hash: head() }]);
  await loadRefTargets(client());
  await loadContainingRefs(client(), head(), {});
  expect(read).not.toHaveBeenCalled();
});
