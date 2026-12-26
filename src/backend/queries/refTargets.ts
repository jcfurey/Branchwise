import type { SimpleGit } from "simple-git";

import { gitFolderOf } from "@/backend/gitClient";
import type { GitRef, RefTarget } from "@/backend/types";
import { readGitWithInput } from "@/backend/utils/runGit";
import { nestedTagCommits } from "@/backend/utils/tags";

const NAMESPACES: ReadonlyArray<readonly [prefix: string, type: GitRef["type"]]> = [
  ["refs/heads/", "head"],
  ["refs/remotes/", "remote"],
  ["refs/tags/", "tag"]
];

/**
 * Whether a subject may be in another encoding than UTF-8. `for-each-ref` prints a message as it
 * is stored, where `git log` converts it: bytes that are not UTF-8 arrive as U+FFFD, and
 * ISO-2022-JP writes ASCII letters between escape sequences.
 */
const mayBeEncoded = (subject: string) => subject.includes("\uFFFD") || subject.includes("\u001B");

/** The subject of each of `commits` in UTF-8, whatever encoding its message is stored in. */
async function subjectsOf(git: SimpleGit, commits: ReadonlySet<string>) {
  const subjects = new Map<string, string>();
  if (commits.size === 0) {
    return subjects;
  }
  const output = await readGitWithInput(
    git,
    ["log", "--no-walk=unsorted", "--stdin", "--format=%H%x00%s"],
    [...commits].join("\n") + "\n",
    { cwd: gitFolderOf(git) }
  );
  for (const line of output.split("\n")) {
    const [hash = "", subject = ""] = line.split("\0");
    subjects.set(hash, subject);
  }
  return subjects;
}

/**
 * Every local branch, remote branch and tag that leads to a commit, with that commit's subject,
 * for Go to. Each group comes in that order, the most recently made first. Symbolic refs such as
 * `origin/HEAD` are left out, and so are tags of anything but a commit, which have no row.
 */
export async function loadRefTargets(git: SimpleGit): Promise<RefTarget[]> {
  // An annotated tag names the tag object; the `*` fields describe the object it points to.
  const text = await git.raw([
    "for-each-ref",
    "--sort=-creatordate",
    "--format=%(refname)%00%(symref)%00%(objecttype)%00%(objectname)%00%(contents:subject)" +
      "%00%(*objecttype)%00%(*objectname)%00%(*contents:subject)",
    ...NAMESPACES.map(([prefix]) => prefix)
  ]);
  const refs = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [ref = "", symref, kind, hash = "", subject = "", peeledKind, peeled = "", about = ""] =
        line.split("\0");
      return symref !== ""
        ? { ref, kind: "symref", hash, subject: "" }
        : kind === "tag"
          ? // A tag of another tag, to be followed further.
            {
              ref,
              kind: peeledKind === "tag" ? "nested" : peeledKind,
              hash: peeled,
              subject: about
            }
          : { ref, kind, hash, subject };
    });
  const nested = await nestedTagCommits(
    git,
    refs.filter(({ kind }) => kind === "nested").map(({ ref }) => ref)
  );
  const subjects = await subjectsOf(
    git,
    new Set([
      ...nested.values(),
      ...refs
        .filter(({ kind, subject }) => kind === "commit" && mayBeEncoded(subject))
        .map(({ hash }) => hash)
    ])
  );
  const targets: RefTarget[] = [];
  for (const [prefix, type] of NAMESPACES) {
    for (const { ref, kind, hash, subject } of refs) {
      const commit = kind === "commit" ? hash : nested.get(ref);
      if (ref.startsWith(prefix) && commit !== undefined) {
        targets.push({
          type,
          name: ref.slice(prefix.length),
          hash: commit,
          subject: subjects.get(commit) ?? subject
        });
      }
    }
  }
  return targets;
}
