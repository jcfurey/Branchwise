import { copyFile, mkdir, mkdtemp, rename, rm, stat, utimes, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import { lock } from "proper-lockfile";
import type { SimpleGit } from "simple-git";

import { requireNothingInTheWay } from "@/backend/actions/commit";
import { requireIdle } from "@/backend/actions/rebase";
import { BranchBatchError } from "@/backend/actions/workflows";
import { gitEnvironment, writeLocalConfig } from "@/backend/gitClient";
import {
  gitDirectory,
  loadOperation,
  loadStashes,
  loadWorktrees,
  readOptional
} from "@/backend/queries/repository";
import {
  BACKUP_NAMESPACE,
  backupRef,
  foreignDetachedRecords,
  readSafetyJournal,
  SAFETY_NET_AGE,
  SAFETY_NET_LIMIT,
  safetyJournalFile,
  safetyTitle,
  safetyWorktree,
  shortRef
} from "@/backend/queries/safetyNet";
import type {
  ActionRequest,
  OperationKind,
  SafetyActionKind,
  SafetyRecord,
  SafetyRefChange
} from "@/backend/types";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import { readGitBytes, readGitWithInput, runGit, runGitWithInput } from "@/backend/utils/runGit";
import { protectUntrackedFiles } from "@/backend/utils/untracked";
import { requireRemoteBranchLease, resolveCommit } from "@/backend/utils/validation";

/** What a destructive action is about to change, worked out before it runs. */
type SafetyPlan = {
  kind: SafetyActionKind;
  /** What the title names; the checked-out branch when left out. */
  subject?: string;
  detail?: string;
  /** Full names of the refs the action may move, create or delete. */
  refs: string[];
  /** The action moves the checked-out branch, or a detached HEAD. */
  movesHead?: boolean;
  mode?: SafetyRecord["mode"];
  undoable?: boolean;
  /** The operation the action may leave stopped, such as a rebase on a conflict. */
  operation?: OperationKind;
  /** Keep the uncommitted changes the action discards: all of them, or only what is staged. */
  saveChanges?: "worktree" | "index";
  /** The full ID the reset moves to, even if HEAD moves again before the journal is written. */
  resetTarget?: string;
  stash?: { hash: string; message: string };
  deletedBranches?: string[];
  /** Expected changes in execution order for a compare-and-swap batch. */
  batch?: SafetyRefChange[];
  /** The reviewed remote tip and the local source to push. A null source deletes the branch. */
  push?: { ref: string; old: string; source: string | null };
  /**
   * A reason to refuse the action that is checked before anything is recorded, so that a
   * refusal leaves no record of an action that never ran.
   */
  guard?: (git: SimpleGit) => Promise<void>;
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** The checked-out branch as a full ref, or `null` for a detached or missing HEAD. */
async function headRef(git: SimpleGit) {
  const ref = (await git.raw(["symbolic-ref", "--quiet", "HEAD"]).catch(() => "")).trim();
  return ref === "" ? null : ref;
}

/** The objects `refs` point to now, unpeeled, so a tag keeps its tag object. Missing refs are left out. */
async function readRefs(git: SimpleGit, refs: string[]) {
  const values = new Map<string, string>();
  const named = refs.filter((ref) => ref !== "HEAD");
  if (named.length > 0) {
    // A pattern also matches the refs below it, so only exact names are taken. Many names are
    // read by namespace instead, which keeps the command line short.
    const patterns =
      named.length > 50
        ? [...new Set(named.map((ref) => ref.split("/").slice(0, 2).join("/") + "/"))]
        : named;
    const output = await git.raw([
      "for-each-ref",
      "--format=%(refname)%00%(objectname)",
      ...patterns
    ]);
    const wanted = new Set(named);
    for (const line of output.split("\n")) {
      const [ref = "", hash = ""] = line.split("\0");
      if (wanted.has(ref)) {
        values.set(ref, hash);
      }
    }
  }
  if (refs.includes("HEAD")) {
    const head = (
      await git.raw(["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")
    ).trim();
    if (head !== "") {
      values.set("HEAD", head);
    }
  }
  return values;
}

/** Apply `update-ref --stdin` instructions all together, or none of them. */
async function updateRefs(git: SimpleGit, lines: string[], message?: string) {
  if (lines.length === 0) {
    return;
  }
  await readGitWithInput(
    git,
    // Backups get no reflog of their own, so the Reflog tab never lists them.
    [
      "-c",
      "core.logAllRefUpdates=true",
      "update-ref",
      ...(message === undefined ? [] : ["-m", message]),
      "--stdin"
    ],
    lines.join("\n") + "\n",
    { writes: true }
  );
}

/** Everything between `branch.` and the last dot is the name, including any dots in it. */
const configuredBranch = (key: string) => key.slice("branch.".length, key.lastIndexOf("."));

/** Only local settings can be lost when a branch is deleted. */
async function branchConfig(git: SimpleGit, names: ReadonlySet<string>) {
  const output = await git
    .raw(["config", "--local", "--null", "--get-regexp", "^branch\\."])
    .catch(() => "");
  const entries: Array<[string, string]> = [];
  for (const item of output.split("\0")) {
    const newline = item.indexOf("\n");
    const key = newline < 0 ? item : item.slice(0, newline);
    const value = newline < 0 ? "" : item.slice(newline + 1);
    if (names.has(configuredBranch(key))) {
      entries.push([key, value]);
    }
  }
  return entries;
}

/**
 * Run a Git command that writes a commit object. Without a configured identity Git refuses, so
 * the backup is then signed with a placeholder rather than refusing the user's action.
 */
async function writeCommit(git: SimpleGit, args: string[], env?: NodeJS.ProcessEnv) {
  try {
    return (await runGit(git, args, undefined, env)).trim();
  } catch {
    const identity = ["-c", "user.name=Branchwise", "-c", "user.email=branchwise@localhost"];
    return (await runGit(git, [...identity, ...args], undefined, env)).trim();
  }
}

/**
 * The paths a command prints with `-z`, one character for each byte, so that a name that is not
 * UTF-8 can be given back to Git.
 */
async function readPaths(git: SimpleGit, args: string[]) {
  return (await readGitBytes(git, args)).toString("latin1").split("\0");
}

/** A path from `readPaths` as text. */
const pathText = (file: string) => Buffer.from(file, "latin1").toString();

/**
 * The tracked files marked assume-unchanged, whose edits Git does not look for, as `readPaths`
 * gives them.
 */
async function assumedUnchanged(git: SimpleGit) {
  // `-v` gives such a file's letter in lower case.
  return (await readPaths(git, ["ls-files", "-v", "-z"]))
    .filter((entry) => /^[a-z] /.test(entry))
    .map((entry) => entry.slice(2));
}

/** Run `git update-index` with `options` for `files` from `readPaths`, in the index `env` names. */
async function markFiles(
  git: SimpleGit,
  options: string[],
  files: string[],
  env: NodeJS.ProcessEnv = gitEnvironment()
) {
  if (files.length > 0) {
    const input = Buffer.from(files.join("\0") + "\0", "latin1");
    await runGitWithInput(git, ["update-index", "-z", ...options, "--stdin"], input, env);
  }
}

/** Mark the files `assumed` as assume-unchanged again, which `git stash apply` undoes for those it writes. */
async function markAgain(git: SimpleGit, assumed: string[]) {
  if (assumed.length === 0) {
    return;
  }
  const tracked = new Set(await readPaths(git, ["ls-files", "-z"]));
  const files = assumed.filter((file) => tracked.has(file));
  // The changes are back in any case; without its mark, a file shows as changed.
  await markFiles(git, ["--assume-unchanged"], files).catch(() => {});
}

/** Run `work` with a copy of the index in which the files `assumed` count like any others. */
async function withIndexCopy<T>(
  git: SimpleGit,
  assumed: string[],
  work: (env: NodeJS.ProcessEnv) => Promise<T>
) {
  const directory = await mkdtemp(path.join(os.tmpdir(), "branchwise-index-"));
  try {
    const original = path.join(await gitDirectory(git), "index");
    const index = path.join(directory, "index");
    await copyFile(original, index);
    // Git compares the contents of files that changed no earlier than their index was written.
    // The copy must not look newer, or a file edited just after the index was written, to the
    // same length, would pass for unchanged.
    const written = Math.floor((await stat(original)).mtimeMs / 1000);
    await utimes(index, written, written);
    const env = { ...gitEnvironment(), GIT_INDEX_FILE: index };
    await markFiles(git, ["--no-assume-unchanged"], assumed, env);
    return await work(env);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Keep the tracked files as they are while the index holds conflicts, which `git stash create`
 * refuses to record: after a stash pop that conflicted, say, where nothing is in progress to
 * abort and a hard reset is the way out. The files, conflict markers and all, are staged into the
 * copy of the index that `env` names and committed in the shape of a stash, with nothing counted
 * as staged, so that Undo brings them back as unstaged changes. `null` when the files are as HEAD
 * has them.
 */
async function saveConflicted(git: SimpleGit, env: NodeJS.ProcessEnv) {
  await runGit(git, ["add", "--update"], undefined, env);
  const tree = (await runGit(git, ["write-tree"], undefined, env)).trim();
  const head = (await git.raw(["rev-parse", "--verify", "HEAD^{tree}"])).trim();
  if (tree === head) {
    return null;
  }
  const staged = await writeCommit(git, [
    "commit-tree",
    "-p",
    "HEAD",
    "-m",
    "Branchwise: nothing staged before a hard reset",
    head
  ]);
  return writeCommit(git, [
    "commit-tree",
    "-p",
    "HEAD",
    "-p",
    staged,
    "-m",
    "Branchwise: conflicted files before a hard reset",
    tree
  ]);
}

/**
 * Keep the staged and unstaged changes to tracked files, which a hard reset discards, as
 * `git stash create` records them, or `null` when there are none. A hard reset compares the
 * contents of files marked assume-unchanged, whose edits a stash passes over, so those are
 * looked for in a copy of the index without the marks.
 */
async function saveWorktree(git: SimpleGit) {
  const assumed = await assumedUnchanged(git);
  const create = async (env?: NodeJS.ProcessEnv) =>
    (await writeCommit(git, ["stash", "create"], env)) || null;
  try {
    return await (assumed.length === 0 ? create() : withIndexCopy(git, assumed, create));
  } catch (error) {
    if ((await git.raw(["ls-files", "--unmerged", "-z"]).catch(() => "")) !== "") {
      return withIndexCopy(git, assumed, (env) => saveConflicted(git, env));
    }
    // A stash cannot hold a file that is only announced, with `git add --intent-to-add`. It is
    // kept as an added file instead, which Undo brings back staged.
    const announced = (
      await readPaths(git, ["diff", "--name-only", "--no-renames", "--diff-filter=A", "-z"])
    ).filter(Boolean);
    if (announced.length === 0) {
      throw error;
    }
    return withIndexCopy(git, assumed, async (env) => {
      await markFiles(git, ["--add", "--remove"], announced, env);
      return create(env);
    });
  }
}

/**
 * Keep what a reset is about to discard, as a commit nothing else needs: for a hard reset the
 * staged and unstaged changes to tracked files; for a mixed reset the staged files, as a commit
 * of the index's tree. `null` when there is nothing to keep, or a mixed reset finds conflicts in
 * the index, which cannot be written as a tree.
 */
async function saveChanges(git: SimpleGit, what: "worktree" | "index") {
  if (what === "worktree") {
    return saveWorktree(git);
  }
  // Submodules that the settings leave out of diffs are staged all the same.
  const staged = await git
    .raw(["diff", "--cached", "--name-only", "--ignore-submodules=none", "-z"])
    .catch(() => "");
  if (staged === "") {
    return null;
  }
  const tree = (await git.raw(["write-tree"]).catch(() => "")).trim();
  if (tree === "") {
    return null;
  }
  return writeCommit(git, [
    "commit-tree",
    "-p",
    "HEAD",
    "-m",
    "Branchwise: staged changes before a mixed reset",
    tree
  ]);
}

/** A name for HEAD's branch in a title, or `HEAD` when detached. */
const headName = (head: string | null) => (head === null ? "HEAD" : shortRef(head));

/** An action that moves the checked-out branch, and may stop part way in `operation`. */
function onHead(kind: SafetyActionKind, operation?: OperationKind): SafetyPlan {
  return { kind, refs: [], movesHead: true, ...(operation === undefined ? {} : { operation }) };
}

/** What `request` would change that Undo must be able to put back, or `null` for a safe action. */
function safetyPlan(request: ActionRequest): SafetyPlan | null {
  switch (request.command) {
    case "resetToCommit": {
      const mode = request.resetMode;
      if (mode === "hard") {
        return {
          ...onHead("hardReset"),
          saveChanges: "worktree",
          guard: async (git) => {
            // The reset would end a stopped merge too, and Undo brings back only the files: the
            // next commit would hold the other branch's changes without its history.
            if ((await loadOperation(git))?.kind === "merge") {
              throw new Error(l10n.t("Finish or abort the operation already in progress first."));
            }
            await requireNothingInTheWay(git, request.commitHash);
          }
        };
      }
      return mode === "soft"
        ? { ...onHead("softReset"), mode }
        : { ...onHead("mixedReset"), mode, saveChanges: "index" };
    }
    case "mergeBranch":
    case "mergeCommit":
      return onHead("merge", "merge");
    case "cherrypickCommit":
      return onHead("cherryPick", "cherry-pick");
    case "revertCommit":
      return onHead("revert", "revert");
    case "deleteBranch":
      return {
        kind: "deleteBranch",
        subject: request.branchName,
        refs: [`refs/heads/${request.branchName}`],
        deletedBranches: [request.branchName]
      };
    case "deleteTag":
      return {
        kind: "deleteTag",
        subject: request.tagName,
        refs: [`refs/tags/${request.tagName}`]
      };
    case "renameBranch":
      return {
        kind: "renameBranch",
        subject: request.oldName,
        detail: request.newName,
        refs: [`refs/heads/${request.oldName}`, `refs/heads/${request.newName}`]
      };
    case "pushBranch":
      return request.expectedRemoteHash === undefined
        ? null
        : {
            kind: "forcePush",
            subject: `${request.remote}/${request.remoteBranch}`,
            refs: [],
            undoable: false,
            push: {
              ref: `refs/remotes/${request.remote}/${request.remoteBranch}`,
              old: request.expectedRemoteHash,
              source: `refs/heads/${request.branchName}`
            }
          };
    case "repositoryAction":
      break;
    default:
      return null;
  }
  const { action } = request;
  switch (action.kind) {
    case "rebase":
      return onHead("rebase", "rebase");
    case "interactiveRebase":
      return onHead("interactiveRebase", "rebase");
    case "reword":
      return { ...onHead("reword", "rebase"), mode: "soft" };
    case "amendCommit":
      // The staged changes went into the commit; moving the branch back leaves them staged.
      return { ...onHead("amend", "rebase"), mode: "soft" };
    case "absorb":
      // The fixups hold what was staged, and the index still does; moving back leaves it staged.
      return { ...onHead("absorb"), mode: "soft" };
    case "splitCommit":
      // The last part has the split commit's files, so moving back changes no file.
      return { ...onHead("split"), mode: "soft" };
    case "batch":
      return action.operation === "cherry-pick"
        ? onHead("cherryPick", "cherry-pick")
        : onHead("revert", "revert");
    case "fastForward": {
      const names = action.branches.map((branch) => branch.name);
      return {
        kind: "fastForward",
        subject: names.length === 1 ? names[0]! : "",
        detail: names.length === 1 ? "" : String(names.length),
        refs: names.map((name) => `refs/heads/${name}`),
        batch: action.branches.map(({ name, from, to }) => ({
          ref: `refs/heads/${name}`,
          old: from,
          new: to
        })),
        movesHead: action.branches.some((branch) => branch.current)
      };
    }
    case "cleanup": {
      const names = action.plan.branches.map((branch) => branch.name);
      return {
        kind: "cleanup",
        subject: String(names.length),
        refs: names.map((name) => `refs/heads/${name}`),
        batch: action.plan.branches.map(({ name, hash }) => ({
          ref: `refs/heads/${name}`,
          old: hash,
          new: null
        })),
        deletedBranches: names
      };
    }
    case "stash":
      return action.operation === "drop"
        ? {
            kind: "dropStash",
            subject: action.stash.message,
            refs: [],
            stash: { hash: action.stash.hash, message: action.stash.message }
          }
        : null;
    case "sync":
      return action.operation === "push" && action.force && action.plan.remoteHead
        ? {
            kind: "forcePush",
            subject: `${action.plan.remote}/${action.plan.remoteBranch}`,
            refs: [],
            undoable: false,
            push: {
              ref: `refs/remotes/${action.plan.remote}/${action.plan.remoteBranch}`,
              old: action.plan.remoteHead,
              source: action.plan.local
            }
          }
        : null;
    case "deleteRemoteRef":
      return action.refType === "branch"
        ? {
            kind: "deleteRemoteBranch",
            subject: `${action.remote}/${action.name}`,
            refs: [],
            undoable: false,
            guard: (git) =>
              requireRemoteBranchLease(git, action.remote, action.name, action.expectedRemoteHash),
            push: {
              ref: `refs/remotes/${action.remote}/${action.name}`,
              old: action.expectedRemoteHash,
              source: null
            }
          }
        : null;
    default:
      return null;
  }
}

/** The milliseconds a record or backup id starts with. */
const idTime = (id: string) => Number(id.split("-")[0]);

/** A new id, after every id the journal holds. */
function newId(records: SafetyRecord[]) {
  const now = Date.now();
  const last = records.at(-1);
  const lastTime = last === undefined ? 0 : idTime(last.id);
  if (now > lastTime) {
    return `${now}-0`;
  }
  return `${lastTime}-${Number(last!.id.split("-")[1] ?? 0) + 1}`;
}

/** Serialize journal read-modify-write operations across linked worktrees and extension hosts. */
async function withJournalLock<T>(git: SimpleGit, update: () => Promise<T>) {
  const file = await safetyJournalFile(git);
  await mkdir(path.dirname(file), { recursive: true });
  const release = await lock(file, {
    realpath: false,
    retries: { retries: 40, minTimeout: 25, maxTimeout: 500, randomize: true }
  });
  try {
    return await update();
  } finally {
    await release();
  }
}

/** Replace the journal in one step, so a reader never sees half of it. */
async function writeJournal(git: SimpleGit, records: SafetyRecord[]) {
  const file = await safetyJournalFile(git);
  const temporary = `${file}.${process.pid}.tmp`;
  await writeFile(temporary, JSON.stringify({ version: 1, records }, null, 1) + "\n");
  await rename(temporary, file);
}

/**
 * Keep the newest `SAFETY_NET_LIMIT` records of the last `SAFETY_NET_AGE` seconds and delete the
 * backups of the rest. A backup no record names, as after a lost journal, goes once it is as old.
 */
async function pruned(git: SimpleGit, records: SafetyRecord[]) {
  const oldest = Date.now() / 1000 - SAFETY_NET_AGE;
  const kept = records.filter((record) => record.date >= oldest).slice(-SAFETY_NET_LIMIT);
  const keptIds = new Set(kept.map((record) => record.id));
  const refs = await git.raw(["for-each-ref", "--format=%(refname)", BACKUP_NAMESPACE]);
  const stale = refs
    .split("\n")
    .filter((ref) => ref.startsWith(BACKUP_NAMESPACE))
    .filter((ref) => {
      const id = ref.slice(BACKUP_NAMESPACE.length).split("/")[0]!;
      return (
        !keptIds.has(id) &&
        (records.some((record) => record.id === id) || !(idTime(id) / 1000 >= oldest))
      );
    });
  await updateRefs(
    git,
    stale.map((ref) => `delete ${ref}`)
  );
  return kept;
}

/** Delete one record and its backups. */
async function dropRecord(git: SimpleGit, records: SafetyRecord[], id: string) {
  const refs = await git.raw(["for-each-ref", "--format=%(refname)", `${BACKUP_NAMESPACE}${id}/`]);
  await updateRefs(
    git,
    refs
      .split("\n")
      .filter(Boolean)
      .map((ref) => `delete ${ref}`)
  );
  await writeJournal(
    git,
    records.filter((record) => record.id !== id)
  );
}

/**
 * Write down what the action is about to replace, and keep each old value under a backup ref,
 * before anything changes. Records still pending when no operation is in progress were finished
 * or aborted elsewhere, so they can no longer be completed. `busy` says that an operation was
 * already stopped part way when the action began.
 */
async function openRecord(
  git: SimpleGit,
  plan: SafetyPlan
): Promise<{ record: SafetyRecord; busy: boolean }> {
  const head = await headRef(git);
  const refs = [...new Set([...plan.refs, ...(plan.movesHead ? [head ?? "HEAD"] : [])])];
  const [values, records, operation, worktree] = await Promise.all([
    readRefs(git, refs),
    readSafetyJournal(git),
    loadOperation(git).catch(() => null),
    safetyWorktree(git)
  ]);
  // A batch may only replace its reviewed tips. Keep the same values in the backup
  // refs and journal even if a branch changes twice before the action validates it.
  if (plan.batch?.some(({ ref, old }) => values.get(ref) !== old)) {
    throw new Error(
      plan.kind === "cleanup"
        ? l10n.t("The branch cleanup plan changed. Review the merged branches again.")
        : l10n.t("The branches or their upstreams changed. Review the fast-forwards again.")
    );
  }
  const saved = plan.saveChanges === undefined ? null : await saveChanges(git, plan.saveChanges);
  const id = newId(records);
  const changes: SafetyRefChange[] = plan.push
    ? [{ ref: plan.push.ref, old: plan.push.old, new: plan.push.old }]
    : refs.map((ref) => ({ ref, old: values.get(ref) ?? null, new: values.get(ref) ?? null }));
  const record: SafetyRecord = {
    id,
    kind: plan.kind,
    subject: plan.subject ?? headName(head),
    detail: plan.detail ?? "",
    date: Math.floor(idTime(id) / 1000),
    head,
    worktree,
    mode: plan.mode ?? "keep",
    changes,
    saved,
    stash: plan.stash ?? null,
    config: plan.deletedBranches ? await branchConfig(git, new Set(plan.deletedBranches)) : [],
    undoable: plan.undoable ?? true,
    state: "pending",
    operation: null
  };
  await updateRefs(git, [
    ...changes.flatMap((change, index) =>
      change.old === null ? [] : [`update ${backupRef(id, `old-${index}`)} ${change.old}`]
    ),
    ...(saved === null ? [] : [`update ${backupRef(id, "saved")} ${saved}`]),
    ...(plan.stash ? [`update ${backupRef(id, "stash")} ${plan.stash.hash}`] : [])
  ]);
  if (operation === null) {
    for (const item of records) {
      if (item.state === "pending" && item.worktree === worktree) {
        item.state = "unfinished";
      }
    }
  }
  await writeJournal(git, await pruned(git, [...records, record]));
  return { record, busy: operation !== null };
}

/**
 * Write down what the action changed. A record of nothing is dropped, unless it keeps discarded
 * changes or a dropped stash. With `operation`, an action that stopped part way stays pending
 * until that operation is continued or aborted. An ambiguous failure stays unfinished
 * so its backups remain available without offering to undo another client's work.
 */
async function settleRecord(
  git: SimpleGit,
  record: SafetyRecord,
  changes: SafetyRefChange[],
  operation: OperationKind | "unfinished" | null
): Promise<SafetyRecord | null> {
  const records = await readSafetyJournal(git);
  const index = records.findIndex((item) => item.id === record.id);
  if (index < 0) {
    return null;
  }
  if (operation !== null) {
    records[index] =
      operation === "unfinished"
        ? { ...record, state: "unfinished", operation: null }
        : { ...record, state: "pending", operation };
    await writeJournal(git, records);
    return null;
  }
  // Discarded changes are restored on top of HEAD's commit, which Undo checks like a move.
  const kept = changes.filter(
    (change) =>
      change.old !== change.new || (record.saved !== null && change.ref === (record.head ?? "HEAD"))
  );
  if (kept.length === 0 && record.saved === null && record.stash === null) {
    await dropRecord(git, records, record.id);
    return null;
  }
  const done: SafetyRecord = { ...record, changes: kept, state: "done", operation: null };
  records[index] = done;
  await writeJournal(git, records);
  return done;
}

/**
 * Record `record`'s outcome once its action has finished, failed, or stopped part way. An
 * action that failed while another operation was already stopped (`busy`) was refused because of
 * it: the operation found now is not this action's, and its own record still waits for it.
 */
async function closeRecord(
  git: SimpleGit,
  record: SafetyRecord,
  plan: SafetyPlan,
  succeeded: boolean,
  busy: boolean,
  completed = 0
) {
  if (plan.batch !== undefined) {
    // A rejected plan can see another client's edits between the backup and validation.
    // Only an update that this command completed belongs to Undo. Record its expected tip
    // so that even a later edit before the journal write will invalidate the Undo.
    const applied = succeeded ? plan.batch : plan.batch.slice(0, completed);
    if (applied.length === 0) {
      return settleRecord(git, record, [], null);
    }
    const names = new Set(applied.map((change) => shortRef(change.ref)));
    const partial = {
      ...record,
      config: record.config.filter(([key]) => names.has(configuredBranch(key)))
    };
    if (record.kind === "cleanup") {
      partial.subject = String(applied.length);
    } else {
      partial.subject = applied.length === 1 ? shortRef(applied[0]!.ref) : "";
      partial.detail = applied.length === 1 ? "" : String(applied.length);
    }
    return settleRecord(git, partial, applied, null);
  }
  // Use the known result. Reading the refs back can capture another client's
  // later commit or a branch or tag it already recreated.
  if (succeeded && plan.resetTarget !== undefined) {
    const target = plan.resetTarget;
    const changes = record.changes.map((change) => ({ ...change, new: target }));
    return settleRecord(git, record, changes, null);
  }
  if (record.kind === "deleteBranch" || record.kind === "deleteTag") {
    const changes = succeeded ? record.changes.map((change) => ({ ...change, new: null })) : [];
    return settleRecord(git, record, changes, null);
  }
  if (record.kind === "renameBranch") {
    const [from, to] = record.changes;
    const changes =
      succeeded && from?.old && to?.old === null
        ? [
            { ...from, new: null },
            { ...to, new: from.old }
          ]
        : [];
    return settleRecord(git, record, changes, null);
  }
  if (!succeeded && !busy && plan.operation !== undefined) {
    const operation = await loadOperation(git);
    if (operation?.kind === plan.operation) {
      // An amend of an older commit first commits the staged changes, so its rebase does not
      // begin at the recorded tip.
      const start = await operationStart(git, operation.kind);
      return settleRecord(git, { ...record, start }, record.changes, operation.kind);
    }
  }
  if (plan.push !== undefined) {
    let pushed: string | null = plan.push.old;
    if (succeeded) {
      pushed =
        plan.push.source === null
          ? null
          : (await git.raw(["rev-parse", "--verify", "--end-of-options", plan.push.source])).trim();
    }
    return settleRecord(git, record, [{ ...record.changes[0]!, new: pushed }], null);
  }
  if (record.stash !== null) {
    const dropped =
      succeeded && !(await loadStashes(git)).some((stash) => stash.hash === record.stash!.hash);
    if (!dropped) {
      await dropRecord(git, await readSafetyJournal(git), record.id);
      return null;
    }
  }
  const changes = await currentValues(git, record.changes);
  if (
    !succeeded &&
    plan.saveChanges === "worktree" &&
    changes.every((change) => change.old === change.new) &&
    (await stillThere(git, record.saved))
  ) {
    // Git refused the reset before it changed anything, so there is nothing to undo.
    return settleRecord(git, { ...record, saved: null }, changes, null);
  }
  if (
    !succeeded &&
    (record.saved !== null || changes.some((change) => change.old !== change.new))
  ) {
    return settleRecord(git, record, record.changes, "unfinished");
  }
  return settleRecord(git, record, changes, null);
}

/** Whether the staged and unstaged changes a hard reset was to discard are all still in place. */
async function stillThere(git: SimpleGit, saved: string | null) {
  const trees = async (commit: string | null) =>
    commit === null ? "" : git.raw(["rev-parse", `${commit}^{tree}`, `${commit}^2^{tree}`]);
  try {
    return (await trees(await saveWorktree(git))) === (await trees(saved));
  } catch {
    return false;
  }
}

/** `changes` with each ref's value now as its new value. */
async function currentValues(git: SimpleGit, changes: SafetyRefChange[]) {
  const values = await readRefs(
    git,
    changes.map((change) => change.ref)
  );
  return changes.map(({ ref, old }) => ({ ref, old, new: values.get(ref) ?? null }));
}

/**
 * The commit a stopped operation began at, read while it is still stopped: what a rebase calls
 * its original head, where a sequence of picks or reverts started, and HEAD for a merge or a
 * single pick, which move nothing until they end. `null` when Git's files do not say.
 */
async function operationStart(git: SimpleGit, kind: OperationKind) {
  const directory = await gitDirectory(git);
  const files =
    kind === "rebase"
      ? ["rebase-merge/orig-head", "rebase-apply/orig-head"]
      : kind === "merge"
        ? []
        : ["sequencer/head"];
  for (const file of files) {
    // eslint-disable-next-line no-await-in-loop
    const value = (await readOptional(path.join(directory, file)))?.trim();
    if (value) {
      return value;
    }
  }
  if (kind === "rebase") {
    return null;
  }
  const head = (await git.raw(["rev-parse", "--verify", "--quiet", "HEAD"]).catch(() => "")).trim();
  return head === "" ? null : head;
}

/**
 * Once a stopped operation is continued to its end or aborted, complete the pending record of
 * the action that started it, even if an unrelated tag or branch was deleted meanwhile.
 * A record whose operation began elsewhere than at `start` waited for another operation, one that
 * ended outside Branchwise: it is left unfinished, since completing it with this operation's
 * result would offer an Undo that rewinds the branch past everything done in between.
 */
async function settlePending(git: SimpleGit, kind: OperationKind, start: string | null) {
  if ((await loadOperation(git)) !== null) {
    return;
  }
  const worktree = await safetyWorktree(git);
  const records = await readSafetyJournal(git);
  const last = records.findLast(
    (item) =>
      item.state === "pending" &&
      item.operation !== null &&
      (item.worktree === worktree || item.worktree === undefined)
  );
  if (last?.operation !== kind) {
    return;
  }
  // Old records have no worktree ID. A checked-out branch also identifies its worktree
  // after recovery. A detached HEAD is unambiguous only in a single-worktree repository.
  if (
    last.worktree === undefined &&
    (last.head === null || last.head !== (await headRef(git))) &&
    (await loadWorktrees(git)).length > 1
  ) {
    return;
  }
  const moved = last.changes.find((change) => change.ref === (last.head ?? "HEAD"));
  if (start === null || (last.start ?? moved?.old) !== start) {
    last.state = "unfinished";
    await writeJournal(git, records);
    return;
  }
  await settleRecord(git, last, await currentValues(git, last.changes), null);
}

/**
 * Run `work`, the backend side of `request`, inside the Safety Net: a destructive action is
 * recorded before it starts and refused if that fails, and the record is completed after it.
 * `git` must not be cancellable, so that a cancelled action is still written down.
 */
export async function recordedAction<T>(
  git: SimpleGit,
  request: ActionRequest,
  work: () => Promise<T>
): Promise<{ result: T; record: SafetyRecord | null }> {
  if (request.command === "repositoryAction" && request.action.kind === "recover") {
    const kind = request.action.operation.kind;
    const start = await operationStart(git, kind).catch(() => null);
    try {
      return { result: await work(), record: null };
    } finally {
      await withJournalLock(git, () => settlePending(git, kind, start)).catch(() => {});
    }
  }
  const plan = safetyPlan(request);
  if (plan === null) {
    return { result: await work(), record: null };
  }
  await plan.guard?.(git);
  if (request.command === "resetToCommit") {
    plan.resetTarget = await resolveCommit(git, request.commitHash);
  }
  let record: SafetyRecord;
  let busy: boolean;
  try {
    ({ record, busy } = await withJournalLock(git, () => openRecord(git, plan)));
  } catch (error) {
    throw new Error(
      l10n.t(
        "Branchwise could not keep a backup of what this action replaces, so it did not run it: {0}",
        errorText(error)
      ),
      { cause: error }
    );
  }
  let result: T;
  try {
    result = await work();
  } catch (error) {
    const completed = error instanceof BranchBatchError ? error.completed : 0;
    await withJournalLock(git, () => closeRecord(git, record, plan, false, busy, completed)).catch(
      () => {}
    );
    throw error;
  }
  // The action is done; a record that cannot be completed must not make it look failed.
  return {
    result,
    record: await withJournalLock(git, () => closeRecord(git, record, plan, true, busy)).catch(
      () => null
    )
  };
}

/** A ref's name in a message: `HEAD`, a branch, a tag or a remote branch. */
const refLabel = (ref: string) => (ref === "HEAD" ? "HEAD" : shortRef(ref));

/** Move the checked-out branch, or a detached HEAD, to `target` as `mode` says. */
async function moveHead(git: SimpleGit, mode: SafetyRecord["mode"], target: string) {
  try {
    await runGit(git, ["reset", `--${mode}`, "--quiet", target, "--"]);
  } catch (error) {
    throw new Error(
      l10n.t(
        "Undo would overwrite uncommitted changes, so nothing was changed. Stash them first. {0}",
        errorText(error)
      ),
      { cause: error }
    );
  }
}

/**
 * Whether the index or the tracked files differ from HEAD; `staged` asks about the index only.
 * A submodule counts when it is staged, but not for its files or the commit checked out in it: a
 * hard reset and its Undo leave those alone.
 */
async function hasChanges(git: SimpleGit, staged: boolean) {
  const output = await git.raw([
    "status",
    "--porcelain",
    "--untracked-files=no",
    `--ignore-submodules=${staged ? "none" : "all"}`
  ]);
  return output
    .split("\n")
    .filter(Boolean)
    .some((line) => (staged ? line[0] !== " " : true));
}

/**
 * Refuse while a file marked assume-unchanged has edits where the saved changes `saved` differ
 * from the commit `base` they were made on. Status hides such edits, and Git refuses to write
 * over them only once the branch has moved back.
 */
async function requireNoHiddenChanges(git: SimpleGit, base: string, saved: string) {
  const assumed = await assumedUnchanged(git);
  if (assumed.length === 0) {
    return;
  }
  const names = ["--name-only", "--no-renames", "-z"];
  const restored = new Set((await git.raw(["diff", ...names, base, saved, "--"])).split("\0"));
  const files = assumed.filter((file) => restored.has(pathText(file)));
  if (files.length === 0) {
    return;
  }
  const edited = new Set(
    (
      await withIndexCopy(git, files, (env) => runGit(git, ["diff", ...names], undefined, env))
    ).split("\0")
  );
  const inTheWay = files.map(pathText).filter((file) => edited.has(file));
  if (inTheWay.length > 0) {
    throw new Error(
      l10n.t(
        "Undo would overwrite your changes to files marked assume-unchanged: {0}. Save them elsewhere and discard them first.",
        inTheWay.join(", ")
      )
    );
  }
}

/** Refuse when a branch to restore is checked out in another worktree, whose files would not follow. */
async function requireNotCheckedOutElsewhere(git: SimpleGit, refs: string[]) {
  // A bare repository has no work tree of its own.
  const top = (await git.raw(["rev-parse", "--show-toplevel"]).catch(() => "")).trim();
  const here = top === "" ? null : normalizeRepoPath(top);
  for (const worktree of await loadWorktrees(git)) {
    if (
      !worktree.bare &&
      worktree.path !== here &&
      refs.includes(`refs/heads/${worktree.branch}`)
    ) {
      throw new Error(
        l10n.t(
          "{0} is checked out in the worktree at {1}. Undo it there, or check out another branch there first.",
          worktree.branch,
          worktree.path
        )
      );
    }
  }
}

/**
 * Put every ref of `record` back: the checked-out branch with `git reset` in the record's mode,
 * the others in one compare-and-swap transaction. Nothing changes when any of them has moved.
 */
async function restoreRefs(git: SimpleGit, record: SafetyRecord, title: string) {
  const head = await headRef(git);
  const values = await readRefs(
    git,
    record.changes.map((change) => change.ref)
  );
  for (const change of record.changes) {
    const current = values.get(change.ref) ?? null;
    if (current !== change.new || (change.ref === "HEAD" && head !== null)) {
      throw new Error(
        l10n.t(
          "{0} changed after the {1}, so Undo would discard later work. Nothing was changed.",
          refLabel(change.ref),
          title
        )
      );
    }
  }
  const checkedOut = record.changes.find((change) => change.ref === (head ?? "HEAD"));
  const others = record.changes.filter((change) => change !== checkedOut);
  await requireNotCheckedOutElsewhere(
    git,
    others.map((change) => change.ref)
  );
  if (record.saved !== null && checkedOut === undefined) {
    throw new Error(
      l10n.t(
        "Check out {0} first: Undo also brings back the uncommitted changes the reset discarded.",
        headName(record.head)
      )
    );
  }
  if ((record.kind === "amend" || record.kind === "absorb") && checkedOut === undefined) {
    // Only the index of the branch's own checkout still holds what was folded in.
    throw new Error(
      l10n.t(
        "Check out {0} first: Undo leaves the changes that went into the commits staged there.",
        headName(record.head)
      )
    );
  }
  if (checkedOut !== undefined) {
    if (checkedOut.old === null || checkedOut.new === null) {
      throw new Error(
        l10n.t("Check out another branch first: Undo would delete {0}.", refLabel(checkedOut.ref))
      );
    }
    // Moving the branch back resets the index, in every mode but soft: what is staged now
    // would come out of it unstaged, or mixed into the files Undo brings back.
    if (record.mode !== "soft" && (await hasChanges(git, true))) {
      throw new Error(
        l10n.t("Undo would unstage your staged changes. Stash or unstage them first.")
      );
    }
    if (record.saved !== null && record.mode === "keep" && (await hasChanges(git, false))) {
      throw new Error(
        l10n.t("Stash your changes first: Undo brings back the changes the reset discarded.")
      );
    }
    if (record.saved !== null && record.mode === "keep") {
      await requireNoHiddenChanges(git, checkedOut.old, record.saved);
    }
    if (record.mode === "keep") {
      // Both reset --keep and stash apply --index may overwrite ignored files. Check
      // every tree before moving a ref, including additions that were only staged.
      const targets =
        record.saved === null
          ? [checkedOut.old]
          : [checkedOut.old, record.saved, record.saved + "^2"];
      await protectUntrackedFiles(git, targets);
    }
    await moveHead(git, record.mode, checkedOut.old);
  }
  try {
    await updateRefs(
      git,
      others.map((change) =>
        change.new === null
          ? `create ${change.ref} ${change.old}`
          : change.old === null
            ? `delete ${change.ref} ${change.new}`
            : `update ${change.ref} ${change.old} ${change.new}`
      ),
      `branchwise: undo ${record.kind}`
    );
  } catch (error) {
    if (checkedOut !== undefined) {
      await moveHead(git, record.mode, checkedOut.new!).catch(() => {});
    }
    throw new Error(
      l10n.t("A ref changed while Undo ran, so nothing was changed: {0}", errorText(error)),
      { cause: error }
    );
  }
  if (record.config.length === 0) {
    return;
  }
  // Read the settings once. Keep any newer value, even an empty one, and restore
  // multivalued entries for the branches we just recreated in their original order.
  const names = new Set(
    record.changes
      .filter((change) => change.new === null && change.ref.startsWith("refs/heads/"))
      .map((change) => shortRef(change.ref))
  );
  const existing = new Set((await branchConfig(git, names)).map(([key]) => key));
  for (const [key, value] of record.config) {
    if (key.startsWith("branch.") && names.has(configuredBranch(key)) && !existing.has(key)) {
      // eslint-disable-next-line no-await-in-loop
      await writeLocalConfig(git, "--add", key, value);
    }
  }
}

/** Rename the branch back, which also moves its reflog, its settings and HEAD if it is checked out. */
async function renameBack(git: SimpleGit, record: SafetyRecord, title: string) {
  const from = record.changes.find((change) => change.old !== null && change.new === null);
  const to = record.changes.find((change) => change.old === null && change.new !== null);
  if (from === undefined || to === undefined) {
    throw new Error(l10n.t("The Safety Net cannot tell how to undo this rename."));
  }
  const values = await readRefs(git, [from.ref, to.ref]);
  if (values.get(to.ref) !== to.new || values.has(from.ref)) {
    throw new Error(
      l10n.t(
        "{0} changed after the {1}, so Undo would discard later work. Nothing was changed.",
        refLabel(values.has(from.ref) ? from.ref : to.ref),
        title
      )
    );
  }
  await git.raw(["branch", "-m", "--", shortRef(to.ref), shortRef(from.ref)]);
}

/**
 * Put back what the recorded action `id` replaced. Whatever Undo replaces in turn is kept under
 * the record's backups too, so an Undo can itself be reversed from the reflog or the Safety Net.
 */
export function undoSafetyRecord(git: SimpleGit, id: string) {
  return withJournalLock(git, () => undoRecordedChanges(git, id));
}

async function undoRecordedChanges(git: SimpleGit, id: string) {
  await requireIdle(git);
  const records = await readSafetyJournal(git);
  const record = records.find((item) => item.id === id);
  if (record === undefined) {
    throw new Error(l10n.t("The Safety Net no longer keeps this action. Refresh the list."));
  }
  const title = safetyTitle(record);
  if (record.state === "undone") {
    throw new Error(l10n.t("The {0} was already undone.", title));
  }
  if (!record.undoable) {
    throw new Error(
      l10n.t(
        "Branchwise records the {0} but cannot undo it. Its previous commits stay listed in the Safety Net.",
        title
      )
    );
  }
  if (record.state !== "done") {
    throw new Error(
      l10n.t(
        "The {0} did not finish in Branchwise, so Undo cannot tell what it changed. Its previous commits stay listed in the Safety Net.",
        title
      )
    );
  }
  if ((await foreignDetachedRecords(git, [record])).has(record.id)) {
    throw new Error(l10n.t("Undo this detached HEAD change in the worktree where it was made."));
  }
  await updateRefs(
    git,
    record.changes.flatMap((change, index) =>
      change.new === null ? [] : [`update ${backupRef(id, `new-${index}`)} ${change.new}`]
    )
  );
  if (record.stash !== null) {
    if ((await loadStashes(git)).some((stash) => stash.hash === record.stash!.hash)) {
      throw new Error(l10n.t("This stash is already in the stash list."));
    }
    await git.raw(["stash", "store", "-m", record.stash.message, record.stash.hash]);
  } else if (record.kind === "renameBranch") {
    await renameBack(git, record, title);
  } else {
    await restoreRefs(git, record, title);
  }
  const undone = { ...record, state: "undone" as const };
  await writeJournal(
    git,
    records.map((item) => (item.id === id ? undone : item))
  );
  if (record.saved !== null) {
    try {
      if (record.mode === "mixed") {
        // The files are as the reset left them; only the staged versions come back. Unlike
        // read-tree, a reset of every path keeps the index's marks, so that files outside a
        // sparse checkout, or hidden from status, do not show up as deleted or changed.
        await runGit(git, ["reset", "--quiet", record.saved, "--", ":/"]);
        await runGit(git, ["update-index", "-q", "--refresh"]).catch(() => {});
      } else {
        const assumed = await assumedUnchanged(git);
        // Git restores the index with `git apply`, which would otherwise fix or refuse trailing
        // blanks as the user's settings say.
        await runGit(git, [
          "-c",
          "apply.whitespace=nowarn",
          "stash",
          "apply",
          "--index",
          record.saved
        ]);
        await markAgain(git, assumed);
      }
    } catch (error) {
      throw new Error(
        l10n.t(
          "The refs are back, but the discarded changes could not be applied. They are kept as commit {0}: {1}",
          record.saved,
          errorText(error)
        ),
        { cause: error }
      );
    }
  }
}
