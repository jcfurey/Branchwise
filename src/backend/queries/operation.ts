import { createHash } from "node:crypto";
import path from "node:path";

import type { GitClient } from "@/backend/gitClient";
import type { OperationKind, OperationState, WorkspaceOperation } from "@/backend/types";
import { gitDirectory, readOptional } from "@/backend/utils/gitDirectory";
import { readGitCode } from "@/backend/utils/runGit";
import { resolveCommit } from "@/backend/utils/validation";

/**
 * What a repository that keeps its refs in a reftable writes to the file `HEAD`, for tools that
 * look for one there. Its checked-out branch is in the reftable.
 */
const REFTABLE_HEAD = "ref: refs/heads/.invalid";

/** Whether the repository with the Git directory `directory` keeps its refs in a reftable. */
async function hasReftable(directory: string) {
  return (await readOptional(path.join(directory, "HEAD")))?.trim() === REFTABLE_HEAD;
}

/** The commit that `name`, such as `CHERRY_PICK_HEAD`, holds in the Git directory `cwd`, or null. */
async function pseudoRef(git: GitClient, cwd: string, name: string) {
  const { stdout, code } = await readGitCode(
    git,
    ["--git-dir=.", "show-ref", "--verify", "--hash", name],
    // Git says that there is no such ref with 1 or 128, depending on its version.
    [0, 1, 128],
    { cwd }
  );
  return code === 0 ? stdout : null;
}

/**
 * What `name`, such as `MERGE_HEAD` or `CHERRY_PICK_HEAD`, holds in the Git directory
 * `directory`, or null. A reftable keeps the marks of a cherry-pick and a revert with the refs.
 */
export async function readMarker(git: GitClient, directory: string, name: string) {
  const contents = await readOptional(path.join(directory, name));
  return contents === null && (await hasReftable(directory))
    ? pseudoRef(git, directory, name)
    : contents;
}

/** The operation that the contents of its marker files, in the order below, say is stopped. */
function operationIn(contents: (string | null)[]): OperationKind | undefined {
  if (contents[0] !== null || contents[1] !== null) {
    return "rebase";
  }
  if (contents[2] !== null) {
    return "merge";
  }
  if (contents[3] !== null || contents[5]?.startsWith("pick ")) {
    return "cherry-pick";
  }
  if (contents[4] !== null || contents[5]?.startsWith("revert ")) {
    return "revert";
  }
  return undefined;
}

/**
 * The operation markers belong to one worktree, including in a shared repository. `directory` is
 * the Git directory of the worktree asked about.
 */
export async function readOperationMarkers(git: GitClient, directory: string) {
  const files = [
    "rebase-merge/head-name",
    "rebase-apply/head-name",
    "MERGE_HEAD",
    "CHERRY_PICK_HEAD",
    "REVERT_HEAD",
    "sequencer/todo"
  ];
  const contents = await Promise.all(files.map((file) => readOptional(path.join(directory, file))));
  let kind = operationIn(contents);
  if (kind === undefined && (await hasReftable(directory))) {
    // There, the marks of a stopped cherry-pick or revert are kept with the refs, and one of a
    // single commit leaves no file at all.
    [contents[3] = null, contents[4] = null] = await Promise.all(
      ["CHERRY_PICK_HEAD", "REVERT_HEAD"].map((name) => pseudoRef(git, directory, name))
    );
    kind = operationIn(contents);
  }
  return kind === undefined ? null : { kind, contents };
}

/** `directory` is the repository's Git directory, when the caller has it already. */
export async function loadOperation(
  git: GitClient,
  directory?: string
): Promise<OperationState | null> {
  const markers = await readOperationMarkers(git, directory ?? (await gitDirectory(git)));
  if (markers === null) {
    return null;
  }
  const { kind, contents } = markers;
  // A cherry-pick can stop on a branch that has no commit yet.
  const head = await resolveCommit(git, "HEAD").catch(() => "");
  return {
    kind,
    id: createHash("sha256")
      .update(JSON.stringify([kind, head, contents]))
      .digest("hex")
  };
}

/**
 * The operation stopped partway, counting a bisect, which the repository state leaves to its own
 * view since a bisect does not block other work the way a stopped merge does.
 */
export async function loadOperationKind(
  git: GitClient,
  directory?: string
): Promise<WorkspaceOperation | null> {
  directory ??= await gitDirectory(git);
  const [operation, bisect] = await Promise.all([
    loadOperation(git, directory),
    readOptional(path.join(directory, "BISECT_START"))
  ]);
  return operation?.kind ?? (bisect === null ? null : "bisect");
}
