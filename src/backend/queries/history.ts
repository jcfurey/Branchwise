import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import {
  LINE_HISTORY_LIMIT,
  lineLogOption,
  lineLogRecords,
  lineSpan
} from "@/backend/queries/lineHistory";
import { loadStatistics } from "@/backend/queries/statistics";
import type {
  BatchPlan,
  Comparison,
  DateType,
  FileRestorePlan,
  HistoryFilter,
  HistoryPage,
  HistoryQuery,
  HistoryQueryData,
  ReflogEntry,
  StagedPlan
} from "@/backend/types";
import {
  differsFromIndex,
  fileSnapshot,
  HISTORY_PAGE_SIZE,
  historyFormat,
  historyPage,
  literalPath,
  pageOffset,
  parseHistory,
  repoFile
} from "@/backend/utils/history";
import { headBranchName } from "@/backend/utils/refs";
import { remoteVisibility, type RemoteVisibility } from "@/backend/utils/remoteVisibility";
import { readGit, readGitWithInput } from "@/backend/utils/runGit";
import { nestedTagCommits } from "@/backend/utils/tags";
import { resolveCommit } from "@/backend/utils/validation";

const logArgs = (offset: number, count = HISTORY_PAGE_SIZE + 1, dateType?: DateType) => [
  "log",
  "-z",
  "--format=" + historyFormat(dateType),
  "--date-order",
  "--max-count=" + count,
  "--skip=" + pageOffset(offset)
];

/** How many matching branch and tag names a search lists above its results. */
const REF_SUGGESTIONS = 20;

/** A branch, remote branch or tag, by full name, with the commit it points to. */
type RefTip = { ref: string; name: string; tag: boolean; commit: string };

/**
 * Every visible branch, remote branch and tag that points to a commit, directly or through
 * annotated tags. Branches follow the graph's remote visibility and hidden-branch patterns.
 */
async function refTips(git: SimpleGit, visibility: RemoteVisibility): Promise<RefTip[]> {
  const [output, { excluded, hiddenBranches }] = await Promise.all([
    git.raw([
      "for-each-ref",
      "--format=%(refname)%00%(objecttype)%00%(objectname)%00%(*objecttype)%00%(*objectname)",
      "refs/heads/",
      "refs/tags/",
      "refs/remotes/"
    ]),
    remoteVisibility(git, visibility)
  ]);
  const tips: RefTip[] = [];
  const lines = output.split("\n").map((line) => line.split("\0"));
  const nested = await nestedTagCommits(
    git,
    lines.filter(([, , , peeledType]) => peeledType === "tag").map(([ref]) => ref!)
  );
  for (const [ref, type, object, peeledType, peeled] of lines) {
    if (!ref) {
      continue;
    }
    const commit = type === "commit" ? object : peeledType === "commit" ? peeled : nested.get(ref);
    if (commit === undefined) {
      continue;
    }
    const kind = /^refs\/(heads|tags|remotes)\//.exec(ref)?.[1];
    const name = ref.slice(`refs/${kind}/`.length);
    if (
      kind === "remotes" &&
      (visibility.showRemoteBranches === false || excluded.has(name) || name.endsWith("/HEAD"))
    ) {
      continue;
    }
    if (kind === "heads" && hiddenBranches.has(name)) {
      continue;
    }
    tips.push({ ref, name, tag: kind === "tags", commit: commit! });
  }
  return tips;
}

/** Whether a branch or tag name matches a search field: literal text, or a regular expression. */
function nameMatcher(pattern: string, regex: boolean): (name: string) => boolean {
  if (!regex) {
    const needle = pattern.toLowerCase();
    return (name) => name.toLowerCase().includes(needle);
  }
  let expression: RegExp;
  try {
    expression = new RegExp(pattern, "i");
  } catch {
    throw new Error(l10n.t("'{0}' is not a valid regular expression.", pattern));
  }
  return (name) => expression.test(name);
}

/**
 * Those of `commits` that changed `path`, as Git's history of a path counts them: a merge only
 * when it differs there from every parent. Asked to show named commits without walking on, not
 * every version of Git leaves out the ones that did not change the path.
 */
async function changingPath(git: SimpleGit, commits: string[], path: string) {
  // Git names a commit once for each parent it differs from there, and a commit without
  // parents once if it has the path.
  const output = await readGitWithInput(
    git,
    [
      "diff-tree",
      "--stdin",
      "--root",
      "-m",
      "-r",
      "--no-patch",
      "--ignore-submodules=none",
      "--format=%H %P",
      "--",
      literalPath(path)
    ],
    commits.join("\n") + "\n"
  );
  const parentsLeft = new Map<string, number>();
  for (const line of output.split("\n").filter(Boolean)) {
    const [hash = "", ...parents] = line.trim().split(" ");
    parentsLeft.set(hash, (parentsLeft.get(hash) ?? Math.max(parents.length, 1)) - 1);
  }
  return commits.filter((hash) => parentsLeft.get(hash) === 0);
}

export async function loadHistory(
  git: SimpleGit,
  filter: HistoryFilter,
  offset: number,
  visibility: RemoteVisibility = {},
  dateType?: DateType
): Promise<HistoryPage> {
  // Git applies `--skip` while it walks the commits, before `-S` or `-G` drops those whose
  // changes do not match, and before `--follow` drops those that did not change the file, so it
  // would skip commits rather than matches, and could skip the one that renamed the file. Such
  // a search reads the matches before this page and leaves them out instead: each page still
  // stops at its last match, and the client's abort signal stops Git whenever the search is
  // replaced.
  const changes = filter.changes ?? "";
  // A line history is bounded, so it is read whole and paged the same way. The format closes
  // each record with a NUL, so that only the records need reading if Git adds the patches.
  const lines = lineSpan(filter);
  const follows = Boolean(filter.path && filter.follow) && !lines;
  const skip = changes || lines || follows ? pageOffset(offset) : 0;
  const args = lines
    ? [
        "log",
        "-z",
        "--format=" + historyFormat(dateType) + "%x00",
        "--date-order",
        "--max-count=" + LINE_HISTORY_LIMIT,
        "--no-patch",
        lineLogOption(lines, filter.path)
      ]
    : changes || follows
      ? logArgs(0, skip + HISTORY_PAGE_SIZE + 1, dateType)
      : logArgs(offset, undefined, dateType);
  for (const [name, value] of [
    ["since", filter.since],
    ["until", filter.until]
  ] as const) {
    if (
      value &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        Number.isNaN(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value)
    ) {
      throw new Error(l10n.t("Enter dates as YYYY-MM-DD."));
    }
    if (value) {
      args.push("--" + name + "=" + value + (name === "until" ? "T23:59:59" : "T00:00:00"));
    }
  }
  if (filter.since && filter.until && filter.since > filter.until) {
    throw new Error(l10n.t("The start date must come before the end date."));
  }
  const regex = filter.regex === true;
  args.push(regex ? "--extended-regexp" : "--fixed-strings", "--regexp-ignore-case");
  if (filter.author) {
    args.push("--author=" + filter.author);
  }
  if (filter.committer) {
    args.push("--committer=" + filter.committer);
  }
  const text = filter.text.trim();
  // The lines belong to one revision's file, so a line history only searches messages.
  const hashSearch =
    !lines && /^[a-f0-9]{7,64}$/i.test(text)
      ? await resolveCommit(git, text).catch(() => null)
      : null;
  if (filter.text && !hashSearch) {
    args.push("--grep=" + filter.text);
  }
  if (changes) {
    // `-S` counts the text's occurrences before and after each commit, as literal text: there
    // is no `--pickaxe-regex`. `-G` matches each added or removed line against the expression.
    // Attached to its option, the text cannot be read as an option, even when it starts with `-`.
    args.push((regex ? "-G" : "-S") + changes);
  }
  if (follows) {
    args.push("--follow", "--name-status", "--diff-merges=first-parent");
  }

  // Branch and tag names: the commits they point to, and names to offer beside the results.
  const byName = !lines && !hashSearch && Boolean(filter.branch || filter.tag);
  const suggest = !lines && !hashSearch && text !== "" && offset === 0;
  const tips = byName || suggest ? await refTips(git, visibility) : [];
  let refs: string[] | undefined;
  if (suggest) {
    const matches = nameMatcher(text, regex);
    refs = tips
      .filter((tip) => matches(tip.name))
      .slice(0, REF_SUGGESTIONS)
      .map((tip) => tip.ref);
  }
  // The commits to show without walking on from them, when an ID or names say which.
  let commits = hashSearch ? [hashSearch] : undefined;
  if (byName) {
    const branch = filter.branch ? nameMatcher(filter.branch, regex) : null;
    const tag = filter.tag ? nameMatcher(filter.tag, regex) : null;
    commits = [
      ...new Set(
        tips.filter((tip) => (tip.tag ? tag : branch)?.(tip.name) === true).map((tip) => tip.commit)
      )
    ];
  }
  if (commits !== undefined && commits.length > 0 && filter.path && !follows) {
    commits = await changingPath(git, commits, filter.path);
  }
  if (commits?.length === 0) {
    return { entries: [], more: false, ...(refs ? { refs } : {}) };
  }

  if (commits) {
    // Those commits alone, newest first, and only if they meet the other filters: without
    // `--no-walk` Git goes on from them and shows the nearest ancestors that do. It comes last,
    // since `--max-count` cancels it. Any number of commits fits on standard input.
    args.splice(args.indexOf("--date-order"), 1);
    args.push("--no-walk=sorted", "--stdin");
  } else if (filter.revision) {
    args.push(await resolveCommit(git, filter.revision));
  } else if (lines) {
    args.push("HEAD");
  } else {
    const { branchArgs, logArgs: refArgs } = await remoteVisibility(git, visibility);
    args.push(...branchArgs, "--tags", ...refArgs);
    const head = await git.raw(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.trim()) {
      args.push(head.trim());
    }
  }
  args.push("--");
  if (filter.path && !lines) {
    args.push(literalPath(filter.path));
  }
  // Read without simple-git, which would refuse text or a file's name that holds an option's.
  const output = commits
    ? await readGitWithInput(git, args, commits.join("\n") + "\n")
    : await readGit(git, args);
  const entries = parseHistory(lines ? lineLogRecords(output, "NGG-HISTORY", 6) : output);
  return { ...historyPage(entries.slice(skip)), ...(refs ? { refs } : {}) };
}

export async function compareCommits(
  git: SimpleGit,
  left: string,
  right: string,
  side: "left" | "right",
  offset: number
) {
  const [a, b] = await Promise.all([resolveCommit(git, left), resolveCommit(git, right)]);
  return historyPage(
    parseHistory(
      await git.raw([...logArgs(offset), side === "left" ? b + ".." + a : a + ".." + b, "--"])
    )
  );
}

export async function loadComparison(
  git: SimpleGit,
  left: string,
  right: string,
  mergeBase: boolean
): Promise<Comparison> {
  const [a, b] = await Promise.all([resolveCommit(git, left), resolveCommit(git, right)]);
  const base = mergeBase ? (await git.raw(["merge-base", a, b])).trim() : a;
  if (!base) {
    throw new Error(l10n.t("These revisions do not have a common ancestor."));
  }
  const [changes, leftOnly, rightOnly] = await Promise.all([
    git.raw([
      "diff",
      "--no-ext-diff",
      "--no-textconv",
      "--name-status",
      "-z",
      "--find-renames",
      base,
      b,
      "--"
    ]),
    compareCommits(git, a, b, "left", 0),
    compareCommits(git, a, b, "right", 0)
  ]);
  const fields = changes.split("\0");
  const files: Comparison["files"] = [];
  for (let index = 0; index < fields.length && fields[index];) {
    const status = fields[index++]!;
    const before = fields[index++]!;
    const after = /^[RC]/.test(status) ? fields[index++]! : before;
    files.push({ status, before, after });
  }
  return { left: a, right: b, base, files, leftOnly, rightOnly };
}

/** The most reflog entries a view reads, so that filtering stays quick however long it is. */
export const REFLOG_LIMIT = 10_000;

/**
 * The operation a reflog message records, and its variant: `commit (amend): fix` is `commit` and
 * `amend`, `pull --rebase (finish): …` is `pull` and `finish`, `merge topic: Fast-forward` is
 * `merge`. A message in no such form, such as `update by push`, is `other`.
 */
export function reflogAction(message: string): { action: string; detail: string } {
  const match = /^([a-z][a-z-]*)(?: [^:(]*)?(?: \(([^)]*)\))?:/.exec(message);
  return { action: match?.[1] ?? "other", detail: match?.[2] ?? "" };
}

/** HEAD and the local branches: the refs whose reflog can be shown on its own. */
async function reflogRefs(git: SimpleGit) {
  const branches = await git.raw(["for-each-ref", "--format=%(refname)", "refs/heads/"]);
  return ["HEAD", ...branches.split("\n").filter(Boolean)];
}

/**
 * Revision arguments that leave out every commit a branch, tag, remote branch or HEAD reaches.
 * Other namespaces, such as the Safety Net's backups, do not count as reaching a commit.
 */
export async function notReachedArgs(git: SimpleGit) {
  const head = (await git.raw(["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  return ["--not", "--branches", "--tags", "--remotes", ...(head ? [head] : [])];
}

/**
 * The commits among `hashes` that no branch, tag, remote branch or HEAD reaches: work that only
 * the reflog still remembers.
 */
async function unreachableCommits(git: SimpleGit, hashes: string[]) {
  if (hashes.length === 0) {
    return new Set<string>();
  }
  const output = await readGitWithInput(
    git,
    ["rev-list", "--stdin", ...(await notReachedArgs(git))],
    [...new Set(hashes)].join("\n") + "\n"
  ).catch(() => "");
  return new Set(output.split("\n").filter(Boolean));
}

/**
 * One page of a reflog: every ref's by default, or HEAD's or one branch's, newest first, narrowed
 * to one operation, to entries whose message, commit subject or ID holds `text`, and with
 * `lostOnly` to commits that only the reflog still reaches. Each entry says whether it is one.
 */
export async function loadReflog(
  git: SimpleGit,
  query: { offset: number; ref?: string; action?: string; text?: string; lostOnly?: boolean }
): Promise<{ entries: ReflogEntry[]; more: boolean; refs: string[]; actions: string[] }> {
  const offset = pageOffset(query.offset);
  const refs = await reflogRefs(git);
  const ref = query.ref ?? "";
  if (ref !== "" && !refs.includes(ref)) {
    throw new Error(l10n.t("{0} has no reflog. Choose HEAD or a local branch.", ref));
  }
  const fields = (
    await git
      .raw([
        "log",
        "-g",
        "-z",
        "--date=unix",
        "--format=%H%x00%gD%x00%gs%x00%s",
        "--max-count=" + REFLOG_LIMIT,
        // The `--` after it tells Git that the name is a ref, also beside a file of that name.
        ...(ref === "" ? ["--all"] : ["--end-of-options", ref, "--"])
      ])
      // There is no reflog to walk before HEAD's first commit.
      .catch((error: unknown) => {
        if (
          /does not have any commits|unknown revision|bad (?:default )?revision/.test(String(error))
        ) {
          return "";
        }
        throw error;
      })
  ).split("\0");
  const all: ReflogEntry[] = [];
  for (let index = 0; index + 3 < fields.length; index += 4) {
    const selector = fields[index + 1]!;
    const message = fields[index + 2]!;
    all.push({
      hash: fields[index]!,
      selector,
      message,
      subject: fields[index + 3]!,
      date: Number(selector.match(/@\{(\d+)\}$/)?.[1] ?? 0),
      ref: selector.replace(/@\{[^}]*\}$/, ""),
      ...reflogAction(message),
      lost: false
    });
  }
  const actions = [...new Set(all.map((entry) => entry.action))].toSorted();
  const needle = (query.text ?? "").trim().toLowerCase();
  let matching = all.filter(
    (entry) =>
      (!query.action || entry.action === query.action) &&
      (needle === "" ||
        entry.message.toLowerCase().includes(needle) ||
        entry.subject.toLowerCase().includes(needle) ||
        entry.hash.startsWith(needle))
  );
  // Only commits nothing else reaches: one walk over every match, then page those.
  const lostEverywhere = query.lostOnly
    ? await unreachableCommits(
        git,
        matching.map((entry) => entry.hash)
      )
    : null;
  if (lostEverywhere !== null) {
    matching = matching.filter((entry) => lostEverywhere.has(entry.hash));
  }
  const entries = matching.slice(offset, offset + HISTORY_PAGE_SIZE);
  const lost =
    lostEverywhere ??
    (await unreachableCommits(
      git,
      entries.map((entry) => entry.hash)
    ));
  for (const entry of entries) {
    entry.lost = lost.has(entry.hash);
  }
  return {
    entries,
    more: matching.length > offset + HISTORY_PAGE_SIZE,
    refs,
    actions
  };
}

export async function sourceFile(git: SimpleGit, source: string, file: string) {
  const hash = await resolveCommit(git, source);
  const line = await git.raw(["ls-tree", "-z", hash, "--", literalPath(file)]);
  const match = /^(100644|100755|120000) blob ([a-f0-9]{40,64})\t/.exec(line);
  if (!match) {
    throw new Error(l10n.t("This revision does not contain that file."));
  }
  return { hash, mode: match[1]!, blob: match[2]! };
}

export async function loadRestorePlan(
  git: SimpleGit,
  source: string,
  sourcePath: string,
  destination: string
): Promise<FileRestorePlan> {
  const file = await sourceFile(git, source, sourcePath);
  const target = repoFile(destination);
  const [snapshot, status, differs] = await Promise.all([
    fileSnapshot(git, target),
    git.raw([
      "status",
      "--porcelain=v1",
      "--untracked-files=all",
      "--ignored",
      "-z",
      "--",
      literalPath(target)
    ]),
    differsFromIndex(git, target)
  ]);
  return {
    source: file.hash,
    sourcePath: repoFile(sourcePath),
    destination: target,
    snapshot,
    dirty: status.length > 0 || differs
  };
}

export async function loadStagedPlan(git: SimpleGit, target: string): Promise<StagedPlan> {
  const [head, hash] = await Promise.all([resolveCommit(git, "HEAD"), resolveCommit(git, target)]);
  if ((await git.raw(["merge-base", head, hash])).trim() !== hash) {
    throw new Error(l10n.t("Choose a commit on the current branch to fix up."));
  }
  // Every staged submodule is part of the commit, even one that the settings leave out of diffs.
  const files = (
    await git.raw(["diff", "--cached", "--name-only", "--ignore-submodules=none", "-z", "--"])
  )
    .split("\0")
    .filter(Boolean);
  if (files.length === 0) {
    throw new Error(l10n.t("Stage the changes to include in the fixup commit first."));
  }
  return { head, target: hash, tree: (await git.raw(["write-tree"])).trim(), files };
}

export async function loadBatchPlan(git: SimpleGit, hashes: string[]): Promise<BatchPlan> {
  if (hashes.length === 0 || hashes.length > 100 || new Set(hashes).size !== hashes.length) {
    throw new Error(l10n.t("Select between 1 and 100 distinct commits."));
  }
  // One process lists every commit in the order given; a missing one fails the whole plan.
  const entries = parseHistory(
    await git.raw([
      "log",
      "--no-walk=unsorted",
      "-z",
      "--format=" + historyFormat(),
      "--end-of-options",
      ...hashes.map((hash) => `${hash}^{commit}`),
      "--"
    ])
  );
  if (entries.length !== hashes.length) {
    throw new Error(l10n.t("Select between 1 and 100 distinct commits."));
  }
  return {
    head: await resolveCommit(git, "HEAD"),
    branch: await headBranchName(git),
    entries
  };
}

/** `dateType` is the date that the rows of a history show. */
export async function historyQuery(
  git: SimpleGit,
  query: Exclude<HistoryQuery, { kind: "workspace" }>,
  dateType?: DateType
): Promise<HistoryQueryData> {
  switch (query.kind) {
    case "history":
      return {
        kind: "history",
        page: await loadHistory(git, query.filter, query.offset, query, dateType)
      };
    case "compare":
      return {
        kind: "compare",
        comparison: await loadComparison(git, query.left, query.right, query.mergeBase)
      };
    case "compareCommits":
      return {
        kind: "compareCommits",
        page: await compareCommits(git, query.left, query.right, query.side, query.offset)
      };
    case "reflog":
      return { kind: "reflog", ...(await loadReflog(git, query)) };
    case "statistics":
      return { kind: "statistics", statistics: await loadStatistics(git, query) };
    case "restorePlan":
      return {
        kind: "restorePlan",
        plan: await loadRestorePlan(git, query.source, query.sourcePath, query.destination)
      };
    case "stagedPlan":
      return { kind: "stagedPlan", plan: await loadStagedPlan(git, query.target) };
    case "batchPlan":
      return { kind: "batchPlan", plan: await loadBatchPlan(git, query.hashes) };
  }
}
