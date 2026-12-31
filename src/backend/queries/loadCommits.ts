import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { graftState, graphPage, type GraphPage } from "@/backend/queries/graphPages";
import { signedCommits } from "@/backend/queries/signatures";
import { countChangedEntries } from "@/backend/queries/workingTree";
import type { DateType, GitCommitNode, GitLogEntry, GitRef, QueryResult } from "@/backend/types";
import { branchListRef } from "@/backend/utils/refs";
import { remoteVisibility } from "@/backend/utils/remoteVisibility";
import { readGit } from "@/backend/utils/runGit";

type LoadCommitsInput = {
  branchName: string;
  maxCommits: number;
  showRemoteBranches: boolean;
  hiddenRemotes?: string[];
  hiddenBranchPatterns?: string[];
  /** The branch the user chose, which stays in the graph whatever the patterns say. */
  shownBranch?: string;
  hard: boolean;
  dateType: DateType;
  showUncommittedChanges: boolean;
  /** Whether to mark the signed commits, which reads the page's commits once more. On if absent. */
  showSignatures?: boolean;
};

/** Hash, parents, author name, author email, timestamp and subject. */
const FIELDS_PER_COMMIT = 6;

/** A full SHA-1 or SHA-256 object ID, as `%H` and `%P` print them. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

const incompleteRecord = () => new Error(l10n.t("Git returned an incomplete graph record."));

/**
 * Commits from the graph's `git log -z`, which ends every field with NUL. Output that is cut
 * short or out of step throws instead of shifting fields into the wrong commits. Content is
 * taken as Git gives it: a timestamp Git leaves empty, as it does for a malformed author line,
 * becomes `NaN`.
 */
export function parseLog(stdout: string): GitLogEntry[] {
  if (stdout === "") {
    return [];
  }
  if (!stdout.endsWith("\0")) {
    throw incompleteRecord();
  }
  const fields = stdout.slice(0, -1).split("\0");
  if (fields.length % FIELDS_PER_COMMIT !== 0) {
    throw incompleteRecord();
  }
  const entries: GitLogEntry[] = [];
  for (let start = 0; start < fields.length; start += FIELDS_PER_COMMIT) {
    const hash = fields[start]!;
    const parents = fields[start + 1]!;
    const date = fields[start + 4]!;
    const parentHashes = parents === "" ? [] : parents.split(" ");
    if (!OBJECT_ID.test(hash) || !parentHashes.every((parent) => OBJECT_ID.test(parent))) {
      throw incompleteRecord();
    }
    entries.push({
      hash,
      parentHashes,
      author: fields[start + 2]!,
      email: fields[start + 3]!,
      date: /^[0-9]+$/.test(date) ? Number(date) : Number.NaN,
      message: fields[start + 5]!
    });
  }
  return entries;
}

/**
 * HEAD's commit and the labels in `git show-ref -d --head` output. A line for an annotated tag
 * names the tag object; the `^{}` line after it names the object the tag chain ends at. Other
 * namespaces, such as `refs/stash`, give no labels. `hidden` names the remote-tracking branches,
 * and `hiddenBranches` the local ones, that give none either. `objects` has what every ref leads
 * to by its full name, and `replaced` says whether refs stand in for other commits.
 */
function parseRefs(
  stdout: string,
  showRemoteBranches: boolean,
  hidden: ReadonlySet<string>,
  hiddenBranches: ReadonlySet<string>
) {
  let head: string | null = null;
  let replaced = false;
  const objects = new Map<string, string>();
  for (const line of stdout.split(/\r\n|\r|\n/)) {
    const space = line.indexOf(" ");
    if (space < 0) {
      continue;
    }
    const hash = line.slice(0, space);
    const ref = line.slice(space + 1);
    if (ref === "HEAD") {
      head = hash;
    } else {
      objects.set(ref.endsWith("^{}") ? ref.slice(0, -"^{}".length) : ref, hash);
      replaced ||= ref.startsWith("refs/replace/");
    }
  }
  const labels: GitRef[] = [];
  for (const [ref, hash] of objects) {
    if (ref.startsWith("refs/heads/")) {
      const name = ref.slice("refs/heads/".length);
      if (!hiddenBranches.has(name)) {
        labels.push({ hash, name, type: "head" });
      }
    } else if (ref.startsWith("refs/tags/")) {
      labels.push({ hash, name: ref.slice("refs/tags/".length), type: "tag" });
    } else if (showRemoteBranches && ref.startsWith("refs/remotes/")) {
      const name = ref.slice("refs/remotes/".length);
      if (!hidden.has(name)) {
        labels.push({ hash, name, type: "remote" });
      }
    }
  }
  return { head, labels, objects, replaced };
}

/**
 * Changed entries in the working tree. Status fails without a work tree, as in a bare
 * repository, which has nothing to show; only then is Git asked which case it is, so the usual
 * load keeps to one process. Any other failure is passed on.
 */
async function workingTreeChanges(git: SimpleGit) {
  try {
    return await countChangedEntries(git);
  } catch (error) {
    const inWorkTree = await git.raw(["rev-parse", "--is-inside-work-tree"]).then(
      (output) => output.trim() !== "false",
      () => true
    );
    if (inWorkTree) {
      throw error;
    }
    return 0;
  }
}

export async function loadCommits(
  git: SimpleGit,
  input: LoadCommitsInput
): Promise<Omit<QueryResult<"loadCommits">, "repo" | "branchName">> {
  const { branchName, showRemoteBranches, hard } = input;
  // Callers send whole numbers from 1 up. Anything else rounds down, to one commit at least.
  const pageSize = Math.max(1, Math.floor(input.maxCommits) || 1);
  const [refs, replacements, visibility, grafts] = await Promise.all([
    git.raw(["show-ref", ...(showRemoteBranches ? [] : ["--heads", "--tags"]), "-d", "--head"]),
    // The refs that replace commits, which the whole listing above has as well.
    showRemoteBranches
      ? ""
      : git.raw(["for-each-ref", "--count=1", "--format=%(refname)", "refs/replace/"]),
    // Even with a branch filter, hidden remotes and branches lose their labels.
    remoteVisibility(git, input),
    graftState(git)
  ]);
  const { head, labels, objects, replaced } = parseRefs(
    refs,
    showRemoteBranches,
    visibility.excluded,
    visibility.hiddenBranches
  );

  // The history starts from the labels just read, which keeps other namespaces, such as the
  // Safety Net's backups under `refs/branchwise/`, out of the graph, and from HEAD, which can be
  // detached. Git gets the commits' IDs, so that the rows fit the labels even when a ref moves
  // meanwhile, and so that the same request always asks for the same history.
  const filter = branchName ? branchListRef(branchName) : null;
  const chosen = filter === null ? undefined : objects.get(filter);
  // A branch the listing does not have goes by its name: a remote one while remote branches are
  // off, which Git finds, or one that is gone, which Git reports.
  const missing = filter !== null && chosen === undefined;
  const tips = new Set<string>();
  if (chosen !== undefined) {
    tips.add(chosen);
  } else if (filter === null) {
    for (const type of ["head", "tag", "remote"]) {
      for (const label of labels.filter((entry) => entry.type === type)) {
        tips.add(label.hash);
      }
    }
    if (head !== null) {
      tips.add(head);
    }
  }
  const lasting = replaced || replacements !== "" || missing ? null : grafts;
  // Without refs that replace commits, one made while Git reads must not count for this page.
  const options = lasting === null ? [] : ["--no-replace-objects"];
  const timestamp = input.dateType === "Author Date" ? "%at" : "%ct";
  const args = [
    ...options,
    "log",
    "-z",
    // One commit more than the page tells whether more history exists.
    `--max-count=${pageSize + 1}`,
    `--format=%H%x00%P%x00%an%x00%ae%x00${timestamp}%x00%s`,
    "--date-order",
    ...(missing ? [filter, "--"] : ["--stdin"])
  ];
  const revisions = missing ? undefined : [...tips].join("\n") + "\n";
  const page: GraphPage =
    tips.size === 0 && !missing
      ? // Asked for nothing, Git would start from HEAD, which has no commit then.
        { entries: [] }
      : await graphPage(git, [...args, revisions ?? ""], lasting, async () =>
          parseLog(await readGit(git, args, revisions))
        );
  const { entries } = page;

  // The page may be shown again, so the rows are copies.
  const commits = entries
    .slice(0, pageSize)
    .map((entry): GitCommitNode =>
      Object.assign({}, entry, { parentHashes: [...entry.parentHashes], refs: [] })
    );
  const byHash = new Map(commits.map((commit) => [commit.hash, commit]));
  for (const label of labels) {
    byHash.get(label.hash)?.refs.push(label);
  }

  const [uncommittedChanges, signed] = await Promise.all([
    // Changes are shown on top of HEAD's commit, so they need that commit on the page.
    input.showUncommittedChanges && head !== null && byHash.has(head) ? workingTreeChanges(git) : 0,
    // The marks only decorate the rows, so a failure to find them leaves them out.
    input.showSignatures === false
      ? new Set<string>()
      : (page.signed ??
        signedCommits(git, [...byHash.keys()], options).then(
          (found) => (page.signed = found),
          () => new Set<string>()
        ))
  ]);
  for (const hash of signed) {
    byHash.get(hash)!.signed = true;
  }
  if (head !== null && uncommittedChanges > 0) {
    commits.unshift({
      hash: "*",
      parentHashes: [head],
      author: "*",
      email: "",
      date: Math.floor(Date.now() / 1000),
      message: "",
      refs: []
    });
  }

  return {
    commits,
    head,
    moreCommitsAvailable: entries.length > pageSize,
    hard,
    uncommittedChanges
  };
}
