import type { GitClient } from "@/backend/gitClient";

/** A path that `git status` lists, and the letter it has in each of the two columns. */
type StatusFile = {
  path: string;
  /** What is staged: a space for nothing, `?` for an untracked file. */
  index: string;
  /** What is changed besides, in the work tree. */
  workTree: string;
  conflicted: boolean;
};

export type Status = {
  /** The checked-out commit, or `null` when the branch has none yet. */
  head: string | null;
  /** The checked-out branch; empty when HEAD is detached. */
  branch: string;
  detached: boolean;
  /** How far the branch is from its upstream; zero without one, or when that was not asked for. */
  ahead: number;
  behind: number;
  /** Every path with a change. The work tree is clean without any. */
  files: StatusFile[];
};

/** Read `git status` once. `options` narrow what Git looks at, which can take long. */
export async function readStatus(git: GitClient, options: string[] = []): Promise<Status> {
  const text = await git.raw(["status", "--porcelain=v2", "--branch", "-z", ...options]);
  const status: Status = {
    head: null,
    branch: "",
    detached: false,
    ahead: 0,
    behind: 0,
    files: []
  };
  const records = text.split("\0");
  for (let index = 0; index < records.length; index++) {
    const record = records[index]!;
    const kind = record[0];
    if (kind === "#") {
      readHeader(status, record);
    } else if (kind === "?") {
      status.files.push({ path: record.slice(2), index: "?", workTree: "?", conflicted: false });
    } else if (kind === "1" || kind === "2" || kind === "u") {
      status.files.push({
        // The path is last, after as many fields as the kind of record has.
        path: afterFields(record, FIELDS[kind]),
        index: record[2] === "." ? " " : record[2]!,
        workTree: record[3] === "." ? " " : record[3]!,
        conflicted: kind === "u"
      });
      if (kind === "2") {
        // A rename or copy: the path it came from is the next record.
        index++;
      }
    }
  }
  return status;
}

/** How many fields stand before the path in each kind of record. */
const FIELDS = { "1": 8, "2": 9, u: 10 };

function afterFields(record: string, count: number) {
  let start = 0;
  for (let field = 0; field < count; field++) {
    start = record.indexOf(" ", start) + 1;
  }
  return record.slice(start);
}

function readHeader(status: Status, record: string) {
  const [, name, value = ""] = /^# branch\.(oid|head|ab) (.*)$/s.exec(record) ?? [];
  if (name === "oid") {
    status.head = value === "(initial)" ? null : value;
  } else if (name === "head") {
    status.detached = value === "(detached)";
    status.branch = status.detached ? "" : value;
  } else if (name === "ab") {
    const counts = /^\+(\d+) -(\d+)$/.exec(value);
    status.ahead = Number(counts?.[1] ?? 0);
    status.behind = Number(counts?.[2] ?? 0);
  }
}

/**
 * Whether anything but untracked files has uncommitted changes, which stops a fast-forward. Git
 * itself keeps one from replacing an untracked file, and the others have nothing to do with it.
 * The untracked files are left out here rather than by `git status --untracked-files=no`, since
 * that also hides those inside a submodule, which a file taking its place would delete.
 */
export function hasTrackedChanges(status: Status) {
  return status.files.some((file) => file.index !== "?");
}
