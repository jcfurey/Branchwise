import type { GitClient } from "@/backend/gitClient";
import { parseTreeRecord } from "@/backend/queries/tree";
import { literalPath } from "@/backend/utils/history";
import { readBytesWithInput, readGitBytes, readGitRecords } from "@/backend/utils/runGit";

/**
 * What to read: the file or folder `path` of the commit `id` names, or the object with that ID
 * when `path` is null. An `id` with a path may end in `^`, for the commit's first parent.
 */
export type Revision = { id: string; path: string | null };

/** As Git's revision syntax writes it. */
const nameOf = ({ id, path }: Revision) => (path === null ? id : `${id}:${path}`);

/** The size in bytes of the file `revision` names, or null when there is no such file. */
export async function revisionSize(git: GitClient, revision: Revision): Promise<number | null> {
  // Git fails for what does not exist, and for a submodule.
  const output = await git.raw(["cat-file", "-s", nameOf(revision)]).catch(() => "");
  return /^\d+$/.test(output.trim()) ? Number(output) : null;
}

/** The text Git and VS Code show for a submodule: the commit it is at. */
const submoduleText = (commit: string) => Buffer.from(`Subproject commit ${commit}\n`);

/** Read, there is nothing of that name, or not known. */
type Answer = Buffer | "missing" | undefined;

/**
 * What `cat-file --batch` printed for each of `wanted`, in order. An object comes after a line
 * with its ID, type and size, and is followed by a newline. Anything else is one line that names
 * no object, or from Git 2.51 on, a submodule's commit.
 */
function parseBatch(output: Buffer, wanted: Revision[]): Answer[] {
  let at = 0;
  return wanted.map(({ path }) => {
    const lineEnd = output.indexOf(10, at);
    if (lineEnd === -1) {
      return undefined;
    }
    const line = output.toString("latin1", at, lineEnd);
    at = lineEnd + 1;
    const [, id = "", type, size] = /^([0-9a-f]+) ([a-z]+)(?: (\d+))?$/.exec(line) ?? [];
    if (size === undefined) {
      return type === "submodule" ? submoduleText(id) : "missing";
    }
    const content = output.subarray(at, at + Number(size));
    at += Number(size) + 1;
    if (type === "blob") {
      return content;
    }
    // A path leads to a commit only through a submodule, one that this repository holds too.
    // Git renders folders, and the objects asked for by ID.
    return type === "commit" && path !== null ? submoduleText(id) : undefined;
  });
}

/** The pathspec for `path`, or nothing for one no commit can hold, such as `../f`. */
function pathspecs(path: string) {
  try {
    return [literalPath(path)];
  } catch {
    return [];
  }
}

/** The commits of the submodules among `paths` of the commit `id` names, by their paths. */
async function submodulesAt(git: GitClient, cwd: string, id: string, paths: string[]) {
  const specs = paths.flatMap(pathspecs);
  // Without a path, Git would list the whole folder.
  if (specs.length === 0) {
    return new Map<string, string | undefined>();
  }
  // Without sizes, which a partial clone would download the files to tell.
  const args = ["ls-tree", "-z", "--full-tree", id, "--", ...specs];
  const { records } = await readGitRecords(git, args, specs.length, { cwd });
  const entries = records.flatMap((record) => parseTreeRecord(record)?.entry ?? []);
  return new Map(entries.map(({ path, commit }) => [path, commit]));
}

/**
 * Prints a commit as one line of a known form, whatever the user's settings are. They say nothing
 * about a file or a folder.
 */
const COMMIT_LINE = ["--no-patch", "--no-color", "--no-show-signature", "--format=commit %H"];

/** What `git show` prints for `revision`. A path that leads to a commit is a submodule. */
async function showRevision(git: GitClient, revision: Revision): Promise<Answer> {
  try {
    // `--end-of-options` keeps even a path that looks like an option inside the revision. The
    // final `--` stops Git from taking a revision it cannot resolve as a path to a file that
    // exists, and showing HEAD instead; on Windows `<id>:dir/../f` names the file `f`.
    const kind = revision.path === null ? [] : COMMIT_LINE;
    const args = ["show", ...kind, "--end-of-options", nameOf(revision), "--"];
    return await readGitBytes(git, args, git.folder);
  } catch {
    return "missing";
  }
}

/** Whether `answer` is a commit as `COMMIT_LINE` prints one, or a file of that text. */
const showsCommit = (answer: Answer) =>
  Buffer.isBuffer(answer) && /^commit [0-9a-f]{40,64}\n$/.test(answer.toString("latin1", 0, 100));

/**
 * The contents of every one of `wanted`, in their order, or null for one that does not exist or
 * cannot be read. Files come from one Git process, whatever their number, and exactly as stored:
 * no filter or text conversion applies. Folders, commits and tags read as `git show` renders
 * them, and a submodule as the line that names its commit. With `oneByOne` each has a process of
 * its own, as many at once as `git` allows: in a partial clone, where each is a download.
 */
export async function readRevisions(
  git: GitClient,
  cwd: string,
  wanted: Revision[],
  oneByOne = false
): Promise<(Buffer | null)[]> {
  const answers = new Map<Revision, Answer>();
  // Git reads one name from each line, and takes a carriage return for a part of its end.
  const listed = oneByOne ? [] : wanted.filter((revision) => !/[\r\n]/.test(nameOf(revision)));
  if (listed.length > 0) {
    const input = listed.map((revision) => `${nameOf(revision)}\n`).join("");
    // One object that cannot be read ends the whole batch, so each is then asked for by itself.
    const batch = await readBytesWithInput(git, ["cat-file", "--batch"], input, cwd).then(
      (output) => parseBatch(output, listed),
      () => []
    );
    for (const [index, revision] of listed.entries()) {
      answers.set(revision, batch[index]);
    }
  }
  const unanswered = wanted.filter((revision) => answers.get(revision) === undefined);
  await Promise.all(
    unanswered.map(async (revision) => answers.set(revision, await showRevision(git, revision)))
  );
  // Before Git 2.51 a submodule reads as missing, like a file that is not there. Read by itself,
  // one whose commit this repository holds too reads as a line about it, which a file can hold.
  const shown = new Set(unanswered);
  const unclear = Map.groupBy(
    wanted.filter((revision) => {
      const answer = answers.get(revision);
      return (
        revision.path !== null &&
        (answer === "missing" || (shown.has(revision) && showsCommit(answer)))
      );
    }),
    ({ id }) => id
  );
  await Promise.all(
    [...unclear].map(async ([id, revisions]) => {
      const paths = revisions.map(({ path }) => path!);
      const commits = await submodulesAt(git, cwd, id, paths).catch(() => null);
      for (const revision of revisions) {
        const commit = commits?.get(revision.path!);
        if (commit !== undefined) {
          answers.set(revision, submoduleText(commit));
        }
      }
    })
  );
  return wanted.map((revision) => {
    const answer = answers.get(revision);
    return Buffer.isBuffer(answer) ? answer : null;
  });
}
