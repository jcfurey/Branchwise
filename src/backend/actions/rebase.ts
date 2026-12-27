import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

import * as l10n from "@vscode/l10n";
import type { SimpleGit } from "simple-git";

import { gitEnvironment } from "@/backend/gitClient";
import { loadBisect } from "@/backend/queries/bisect";
import {
  gitDirectory,
  loadOperation,
  loadRebasePlan,
  readMarker,
  readOptional
} from "@/backend/queries/repository";
import type { OperationKind, RebaseEntry, RebasePlan } from "@/backend/types";
import { readGitWithInput, runGit } from "@/backend/utils/runGit";
import { combinedMessage, squashGroups } from "@/backend/utils/squashGroups";
import { protectFromChanges, protectUntrackedFiles } from "@/backend/utils/untracked";
import { requireCurrentBranch, resolveCommit } from "@/backend/utils/validation";

/**
 * Keeps a rebase to the checked-out branch. With `rebase.updateRefs` set, Git 2.38 and later
 * also move every other branch that points into the rebased commits, which nobody asked for
 * here and the Safety Net does not record. The setting is turned off for the one command
 * instead of passing `--no-update-refs`, an option older Git refuses as unknown.
 */
const ONLY_THIS_BRANCH = ["-c", "rebase.updateRefs=false"];

export async function requireIdle(git: SimpleGit) {
  if ((await loadOperation(git)) !== null) {
    throw new Error(l10n.t("Finish or abort the operation already in progress first."));
  }
  if ((await loadBisect(git)) !== null) {
    throw new Error(l10n.t("Reset the bisect session before starting another Git operation."));
  }
}

// Git invokes editors through a shell, including Git for Windows' sh. User text
// stays in JSON and never becomes shell code or a rebase exec instruction.
function shellQuote(value: string) {
  return "'" + value.replaceAll("'", "'\\''") + "'";
}

/** The folder of the Git directory that holds a running rebase's plan and editor. */
const HELPERS = "branchwise-rebase";

/**
 * The file in Git's own folder of a rebase that says the plan is for that rebase. Git removes it
 * with the folder, also when the rebase is aborted in a terminal, where the helpers stay behind.
 */
const PLANNED = "branchwise-plan";

const EDITOR = `const fs = require("node:fs");
const path = require("node:path");
const [directory, mode, argument] = process.argv.slice(2);
const plan = JSON.parse(fs.readFileSync(path.join(directory, "plan.json"), "utf8"));
if (mode === "sequence") {
  fs.copyFileSync(path.join(directory, "todo"), argument);
  fs.writeFileSync(path.join(path.dirname(argument), "${PLANNED}"), "");
} else if (mode === "amend") {
  // One character for each byte: a message may name no encoding for what it holds.
  const git = (args, input) =>
    require("node:child_process").spawnSync("git", args, { input, encoding: "latin1", windowsHide: true });
  const read = (revision) => {
    const [parents, id, ...lines] = git(
      ["-c", "i18n.logOutputEncoding=UTF-8", "log", "-1", "--no-show-signature", "--no-color", "--format=%P%n%H%n%B", revision, "--"]
    ).stdout.split("\\n");
    return { parents, id, message: trim(lines.join("\\n")) };
  };
  const trim = (text) => text.replace(/^[ \\t\\r\\n]+|[ \\t\\r\\n]+$/g, "");
  const bytes = (text) => trim(Buffer.from(text).toString("latin1"));
  const [head, start] = ["HEAD", fs.readFileSync(path.join(directory, "before"), "utf8").trim()].map(read);
  // A Pick keeps its own message, which only Git has to the letter.
  let message = plan.amend[argument] === null ? read(argument).message : bytes(plan.amend[argument]);
  if (head.parents !== start.id) {
    // The run's first commit was skipped or came out empty, so HEAD is not the commit to amend,
    // unless the others went into the commit before the run instead.
    if (head.id === start.id || head.parents !== start.parents) process.exit(0);
    message = [start.message, bytes(plan.others[argument])].filter(Boolean).join("\\n\\n");
  }
  // Git kept the message itself, byte for byte.
  if (head.message === message) process.exit(0);
  const result = git(
    ["-c", "i18n.commitEncoding=UTF-8", "commit", "--amend", "--only", "--allow-empty", "--allow-empty-message", ...(plan.hooks ? [] : ["--no-verify"]), "--no-verbose", "--cleanup=whitespace", "--file=-"],
    Buffer.from(message + "\\n", "latin1")
  );
  if (result.status !== 0) {
    const said = [result.stdout, result.stderr].map((text) => Buffer.from(text ?? "", "latin1").toString());
    const reason = [...said, result.error?.message].filter(Boolean).join("\\n");
    fs.writeFileSync(path.join(directory, "refusal"), reason);
    process.stderr.write(reason);
  }
  process.exit(result.status ?? 1);
} else {
  const done = fs.readFileSync(path.join(directory, "..", "rebase-merge", "done"), "utf8").trim().split("\\n").at(-1);
  const [action, hash] = (done || "").split(" ");
  const entry = plan.entries.find(e => e.hash === hash);
  if (action === "reword" && entry) fs.writeFileSync(argument, entry.message + "\\n");
}
`;

/** The characters Git chooses a comment character from when `core.commentChar` is `auto`. */
const AUTOMATIC_COMMENT_CHARACTERS = [..."#;@!$%^&|:"];

/** The value of a Git setting, or nothing when it is not set. */
async function setting(git: SimpleGit, key: string) {
  return (await git.raw(["config", "--get", key]).catch(() => "")).replace(/\r?\n$/, "");
}

/**
 * What starts a comment line where Git cleans up a message that came from an editor. With
 * `auto`, Git takes the first of its candidates that no line of the message it offers starts
 * with, which is the commit's old message and says nothing about the new one, so every
 * candidate counts.
 */
async function commentPrefixes(git: SimpleGit) {
  const configured =
    (await setting(git, "core.commentString")) || (await setting(git, "core.commentChar"));
  return configured === "auto" ? AUTOMATIC_COMMENT_CHARACTERS : [configured || "#"];
}

/** Whether Git would take a line of `message` for a comment and drop it. */
function hasCommentLine(message: string, prefixes: string[]) {
  return message.split("\n").some((line) => prefixes.some((prefix) => line.startsWith(prefix)));
}

/** Those of `hashes` that change nothing. Each has a parent, as every commit of a plan does. */
async function emptyCommits(git: SimpleGit, hashes: string[]) {
  if (hashes.length === 0) {
    return new Set<string>();
  }
  const trees = (
    await readGitWithInput(
      git,
      ["cat-file", "--batch-check=%(objectname)"],
      hashes.map((hash) => `${hash}^{tree}\n${hash}^^{tree}\n`).join("")
    )
  ).split("\n");
  return new Set(hashes.filter((_, index) => trees[2 * index] === trees[2 * index + 1]));
}

/**
 * Whether Git's own editor step would lose something of an entry's message: a line that starts
 * like a comment, which Git drops, also where a Fixup into the commit stops on a conflict.
 * Git also reads what an editor wrote in the encoding `i18n.commitEncoding` names, where
 * Branchwise writes UTF-8, and it refuses to reword a commit that changes nothing.
 */
async function losesMessage(git: SimpleGit, entries: RebaseEntry[]) {
  const prefixes = await commentPrefixes(git);
  const encoding = await setting(git, "i18n.commitEncoding");
  const ascii = encoding !== "" && !/^utf-?8$/i.test(encoding);
  const reworded = entries.filter((entry) => entry.action === "reword");
  const empty = await emptyCommits(
    git,
    reworded.map((entry) => entry.hash)
  );
  return ({ hash, action, message }: RebaseEntry) =>
    hasCommentLine(message, prefixes) ||
    (action === "reword" && (empty.has(hash) || (ascii && /\P{ASCII}/u.test(message))));
}

/**
 * Each retained Pick or Reword of a plan with the Squash and Fixup entries that fold into it.
 * Drop entries leave the todo list, so a commit folds into the retained commit before it even
 * with a Drop in between.
 */
function foldedRuns(entries: RebaseEntry[]) {
  const runs: RebaseEntry[][] = [];
  let current: RebaseEntry[] | undefined;
  for (const entry of entries) {
    if (entry.action === "pick" || entry.action === "reword") {
      current = [entry];
      runs.push(current);
    } else if (entry.action !== "drop") {
      current?.push(entry);
    }
  }
  return runs;
}

/**
 * The messages of `entries` that Git is not left to write, by the commit each run of the plan
 * starts with. Git takes a reworded or squashed message from an editor and then drops every
 * line that starts like a comment: `#123 Fix the parser` would vanish, and a message of nothing
 * else stops the rebase. Where `commit.cleanup` or `core.commentChar=auto` keeps such lines, it
 * keeps those that Git explains a squashed message with as well. So these are set by amending
 * the finished commit instead:
 *
 * - every squashed message: the one the user edited, or the one the editor offered, which counts
 *   what was typed for a commit before it became a Squash. Git writes an offered one itself when
 *   it holds letters that could not be read, as in a commit that names no encoding for its
 *   Latin-1 text, which only Git still has;
 * - the commit's own message, which is `null` here, of a Pick that Fixups fold into. Git may drop
 *   lines of it where one of them stops, and older Git writes the commit's header into it when one
 *   is skipped;
 * - a reworded message when Git's way `loses` some of it, or of the message its Fixups fold into
 *   when the Reword is skipped: that is an earlier one of the plan, `original` for a Pick, or the
 *   one of `base`. Any other Reword stays Git's own, which runs the commit hooks.
 */
function amendedMessages(
  entries: RebaseEntry[],
  original: RebaseEntry[],
  base: RebaseEntry,
  loses: (entry: RebaseEntry) => boolean
) {
  const messages = new Map<string, string | null>();
  const picked = new Map(original.map((entry) => [entry.hash, entry]));
  let losesEarlier = loses(base);
  for (const run of foldedRuns(entries)) {
    const first = run[0]!;
    const reworded = first.action === "reword";
    const kept = reworded ? first : picked.get(first.hash)!;
    if (run.some((entry) => entry.action === "squash")) {
      const offered = combinedMessage(run);
      if (first.squashMessage !== undefined || !offered.includes("\uFFFD")) {
        messages.set(first.hash, first.squashMessage ?? offered);
      }
    } else if (!reworded && run.length > 1) {
      messages.set(first.hash, null);
    } else if (reworded && (loses(first) || (run.length > 1 && losesEarlier))) {
      messages.set(first.hash, first.message);
    }
    losesEarlier ||= loses({ ...kept, message: messages.get(first.hash) ?? kept.message });
  }
  return messages;
}

/** What the commits after the first of `run` add to the message of the commit they fold into. */
function othersMessage([first, ...others]: RebaseEntry[]) {
  return combinedMessage([{ ...first!, message: "" }, ...others]);
}

/**
 * The todo list for `entries`, where `amended` are the messages from `amendedMessages`. A run
 * with such a message is folded with Fixup, which keeps the first commit's message without
 * asking, and an exec line after its last commit then amends the result with the message,
 * trimming only whitespace. An exec line before the run notes where it starts, so that the amend
 * can tell when the run's first commit was skipped or resolved to nothing, in Branchwise or in a
 * terminal. It then leaves the commit before the run alone or, when the rest of the run folded
 * into that commit as it does in Git, adds their messages to that commit's. A run that starts
 * among the first `untouched` entries has no such line: it would have Git check out the commit
 * before the run, whose files Git otherwise leaves alone. The amend skips the commit hooks, as Git
 * does for a squash. The exec lines hold no user text, and they ask Git for the helper directory,
 * whose path may contain characters a todo line cannot. Git puts its own directory first on `PATH`
 * for exec lines, so the helper's `git` is the one running the rebase. The exec lines also stay in
 * the todo list while a rebase is stopped for a conflict, so the message is set however the rebase
 * is continued. Every other message is left for Git to write.
 */
function todoList(
  entries: RebaseEntry[],
  amended: ReadonlyMap<string, unknown>,
  untouched: number
) {
  const runs = foldedRuns(entries).filter((run) => amended.has(run[0]!.hash));
  const first = new Set(runs.map((run) => run[0]!.hash));
  const folded = new Set(runs.flatMap((run) => run.slice(1).map((entry) => entry.hash)));
  const last = new Map(runs.map((run) => [run.at(-1)!.hash, run[0]!.hash]));
  const helpers = `d="$(git rev-parse --git-path ${HELPERS})"`;
  const mark = `${helpers} && git rev-parse HEAD > "$d/before"`;
  const amend = `${helpers} && ELECTRON_RUN_AS_NODE=1 ${shellQuote(process.execPath)} "$d/editor.cjs" "$d" amend`;
  return entries
    .map((entry, index) => {
      const starts = first.has(entry.hash);
      const action = starts ? "pick" : folded.has(entry.hash) ? "fixup" : entry.action;
      const target = last.get(entry.hash);
      return (
        (starts && index >= untouched ? `exec ${mark}\n` : "") +
        `${action} ${entry.hash}\n` +
        (target === undefined ? "" : `exec ${amend} ${target}\n`)
      );
    })
    .join("");
}

async function helperDirectory(git: SimpleGit) {
  return path.join(await gitDirectory(git), HELPERS);
}

function editorEnvironment(directory: string) {
  const command = `${shellQuote(process.execPath)} ${shellQuote(path.join(directory, "editor.cjs"))} ${shellQuote(directory)}`;
  return {
    ...gitEnvironment(),
    ELECTRON_RUN_AS_NODE: "1",
    GIT_SEQUENCE_EDITOR: `${command} sequence`,
    GIT_EDITOR: `${command} message`
  };
}

export async function finishRebaseHelpers(git: SimpleGit) {
  if ((await loadOperation(git))?.kind !== "rebase") {
    await rm(await helperDirectory(git), { recursive: true, force: true });
  }
}

/** Run Git with the helper's editors, and keep the helper's own exec lines out of what it says. */
async function runWithHelpers(
  git: SimpleGit,
  args: string[],
  binary: string,
  env: NodeJS.ProcessEnv
) {
  try {
    await runGit(git, args, binary, env);
  } catch (error) {
    if (!(error instanceof Error) || !error.message.includes(HELPERS)) {
      throw error;
    }
    const lines = error.message.split("\n").filter((line) => !line.includes(HELPERS));
    throw new Error(lines.join("\n"), { cause: error });
  }
}

/** A plan as Branchwise keeps it for the time of its rebase. */
type SavedPlan = RebasePlan & {
  /** The messages from `amendedMessages`. Versions before 0.20 kept no such list. */
  amend?: Record<string, string | null>;
  others: Record<string, string>;
  /** Whether the rebase it is for holds the file `PLANNED`. Earlier versions wrote none. */
  marks?: boolean;
};

/**
 * The saved plan as JSON, if it is the one of the rebase in progress. One that another rebase left
 * behind may be damaged, as when the disk was full, and must not keep this one from going on.
 */
async function currentPlan(git: SimpleGit) {
  const state = path.join(await gitDirectory(git), "rebase-merge");
  const directory = await helperDirectory(git);
  const [saved, original, mark] = await Promise.all([
    readOptional(path.join(directory, "plan.json")),
    readOptional(path.join(state, "orig-head")),
    readOptional(path.join(state, PLANNED))
  ]);
  if (saved === null || original === null) {
    return null;
  }
  if (mark !== null) {
    return saved;
  }
  try {
    const plan = JSON.parse(saved) as SavedPlan;
    return plan.head === original.trim() && plan.marks !== true ? saved : null;
  } catch {
    return null;
  }
}

export async function withRecoveryEditor(git: SimpleGit, args: string[], binary: string) {
  const directory = await helperDirectory(git);
  const matches = (await currentPlan(git)) !== null;
  try {
    await runWithHelpers(
      git,
      args,
      binary,
      matches ? editorEnvironment(directory) : { ...gitEnvironment(), GIT_EDITOR: "true" }
    );
  } finally {
    await finishRebaseHelpers(git);
  }
}

/**
 * Refuse a rebase of HEAD onto `target` that would write over local files, in the target's tree
 * or in a commit it replays. Git leaves a linear branch that already contains the target alone.
 */
async function protectFromRebase(git: SimpleGit, target: string) {
  const replayed = (await git.raw(["rev-list", "--parents", `${target}..HEAD`, "--"]))
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split(" "));
  if (replayed.at(-1)?.[1] === target && replayed.every((commit) => commit.length === 2)) {
    return;
  }
  await protectUntrackedFiles(git, [target]);
  await protectFromChanges(
    git,
    replayed.map(([commit]) => [commit!])
  );
}

/**
 * How many picks at the start of `plan`, made from `original`, stay as they are. Git keeps those
 * commits and starts at the last of them, so the files of the ones before are never written.
 */
function untouchedPicks(plan: RebasePlan, original: RebasePlan) {
  const first = plan.entries.findIndex(
    (entry, index) => entry.action !== "pick" || entry.hash !== original.entries[index]!.hash
  );
  return first < 0 ? plan.entries.length : first;
}

/** Refuse `plan`, whose first picks Git keeps, if replaying the rest would write over local files. */
async function protectFromPlan(git: SimpleGit, { entries, base }: RebasePlan, untouched: number) {
  if (untouched === entries.length) {
    return;
  }
  await protectUntrackedFiles(git, [entries[untouched - 1]?.hash ?? base]);
  await protectFromChanges(
    git,
    entries
      .slice(untouched)
      .filter((entry) => entry.action !== "drop")
      .map((entry) => [entry.hash])
  );
}

/**
 * Leave the Squash a rebase stopped at out of the message offered for its group, when nothing of
 * it goes into the combined commit: it is skipped, or nothing is left to commit. Git does the
 * same in the messages it combines. A message the user wrote stays as it is.
 *
 * Returns what puts the commit back in when Git then stays at the same stop, as it does while
 * there are changes that are not staged: the commit may still get something.
 */
async function leaveOutStopped(git: SimpleGit, state: string, skipped: boolean) {
  const file = path.join(await helperDirectory(git), "plan.json");
  const stop = async () => (await readOptional(path.join(state, "stopped-sha")))?.trim();
  const stopped = await stop();
  const saved = stopped ? await currentPlan(git) : null;
  if (!stopped || saved === null) {
    return undefined;
  }
  const plan = JSON.parse(saved) as SavedPlan;
  const entry = plan.entries.find(({ hash }) => hash.startsWith(stopped));
  const run = foldedRuns(plan.entries).find((commits) => commits.includes(entry!));
  const first = run?.[0];
  if (entry?.action !== "squash" || !first || plan.amend?.[first.hash] === undefined) {
    return undefined;
  }
  // The commit that HEAD was at when Git stopped. It is another one when the stopped commit was
  // committed by hand. Git notes none when a hook or the signing program refused a Squash.
  const start = await readOptional(path.join(state, "amend"));
  const [head, staged] = await Promise.all([
    git.raw(["rev-parse", "HEAD"]),
    git.raw(["diff-index", "--cached", "--name-only", "HEAD", "--"])
  ]);
  if (start === null ? !skipped : head.trim() !== start.trim() || (!skipped && staged !== "")) {
    return undefined;
  }
  entry.action = "drop";
  const kept = run!.filter(({ action }) => action !== "drop");
  if (first.squashMessage === undefined) {
    plan.amend[first.hash] = combinedMessage(kept);
  }
  plan.others = { ...plan.others, [first.hash]: othersMessage(kept) };
  await writeFile(file, JSON.stringify(plan), { mode: 0o600 });
  return async () => {
    if ((await stop()) === stopped) {
      await writeFile(file, saved, { mode: 0o600 });
    }
  };
}

/** A command that has Git write a message of several commits, with notes of its own in it. */
const SQUASHES = /^\s*(?:s|squash|(?:f|fixup)\s+-[cC])\s/m;

/** What is left to do where the group Git stopped in ends with a line that sets its message. */
const SETS_MESSAGE = new RegExp(`^(?:(?:f|fixup|d|drop) .*\\n)*(?:x|exec) .*${HELPERS}.* amend `);

/**
 * The list of conflicted files Git writes below a message in comment lines, under a line to cut
 * the message at when `commit.cleanup` is `scissors`.
 */
const CONFLICT_NOTES =
  /\n(.+?) (?:-{24} >8 -{24}\n(?:\1.*\n)*\1 )?Conflicts:\n\1\t.*\n(?:\1.*\n)*$/;

/** The comment line Git starts a revert's message with where `revert.reference` is set. */
const REVERT_REQUEST = /^.+ \*{3} SAY WHY WE ARE REVERTING ON THE TITLE LINE \*{3}\n+/;

/** Replace the message in `file` with what `cut` leaves of it. */
async function cutMessage(file: string, cut: (message: string) => string) {
  // One character for each byte: a message is in the encoding of its commit.
  const message = await readFile(file, "latin1").catch(() => "");
  const kept = cut(message);
  if (kept !== message) {
    await writeFile(file, kept, "latin1");
  }
}

/**
 * Take the list of conflicted files out of the message in `file`, and the blank lines at its end:
 * a rebase that stops adds a line break of its own there. One line break stays, also of a commit
 * without a message: Git refuses to commit with a file that holds nothing at all.
 */
const cutConflictNotes = (file: string) =>
  cutMessage(file, (message) => message.replace(CONFLICT_NOTES, "\n").replace(/(?<!\n)\n+$/, "\n"));

/** A pattern that matches `text` in a message read as one character for each byte. */
const inBytes = (text: string) =>
  Buffer.from(text)
    .toString("latin1")
    .replace(/[$()*+.?[\\\]^{|}]/g, "\\$&");

/**
 * Take what Git found out about the signature of a merged tag out of the message in `file`. It
 * stands in comment lines right below the message of the tag, whose own lines all stay.
 */
async function cutSignatureNotes(git: SimpleGit, file: string) {
  // For a tag, `MERGE_HEAD` holds the ID of the tag itself and not of its commit.
  const tag = await git.raw(["cat-file", "tag", "MERGE_HEAD"]).catch(() => "");
  const signature = tag.lastIndexOf("\n-----BEGIN ");
  if (signature === -1) {
    return;
  }
  const text = inBytes(tag.slice(tag.indexOf("\n\n") + 2, signature).replace(/\n+$/, ""));
  const comment = (await commentPrefixes(git)).map(inBytes).join("|");
  const notes = new RegExp(`(${text}\\n)\\n+(?:(?:${comment})[^\\n]*\\n?)+`);
  await cutMessage(file, (message) => message.replace(notes, "$1"));
}

/**
 * Commit a stopped message as it is: Git adds nothing to it, so there is nothing to clean up.
 * With `commit.verbose`, Git would still cut it at a line like the one it writes above a diff.
 */
const AS_IS = [
  "-c",
  "commit.cleanup=verbatim",
  "-c",
  "commit.status=false",
  "-c",
  "commit.verbose=false"
];

/**
 * Settings that have Git take its own notes out of a squashed message again, whatever
 * `commit.cleanup` keeps. `written` is the message Git has begun, if it has: its first line is
 * such a note. With `core.commentChar=auto`, Git writes the notes with one character and may
 * look for them with another.
 */
async function withoutNotes(git: SimpleGit, written: string | null) {
  const prefixes = await commentPrefixes(git);
  const prefix =
    written === null
      ? prefixes[0]!
      : (prefixes.find((candidate) => written.startsWith(candidate)) ?? written.slice(0, 1));
  const kept = ["whitespace", "verbatim", "scissors"].includes(
    await setting(git, "commit.cleanup")
  );
  return [
    ...(prefixes.length > 1 || prefix !== prefixes[0] ? ["-c", `core.commentChar=${prefix}`] : []),
    ...(kept ? ["-c", "commit.cleanup=default"] : [])
  ];
}

/**
 * Continue, skip or abort the operation in progress. Nobody sees a message in an editor here, so
 * a stopped commit keeps its message as it is, where Git would drop each line that starts like a
 * comment, or add its own notes to the commit when `commit.cleanup` keeps such lines.
 */
export async function recoverOperation(
  git: SimpleGit,
  kind: OperationKind,
  resolution: "continue" | "skip" | "abort",
  binary: string
) {
  let restore: (() => Promise<void>) | undefined;
  const go = async (settings: string[] = []) => {
    try {
      await withRecoveryEditor(git, [...settings, kind, `--${resolution}`], binary);
    } catch (error) {
      await restore?.();
      throw error;
    }
  };
  const directory = await gitDirectory(git);
  if (resolution === "abort" || (resolution === "skip" && kind !== "rebase")) {
    return go();
  }
  if (kind !== "rebase") {
    const heads = { merge: "MERGE_HEAD", "cherry-pick": "CHERRY_PICK_HEAD", revert: "REVERT_HEAD" };
    if ((await readMarker(git, directory, heads[kind])) === null) {
      // The stopped commit was committed or dropped already; only the rest is left.
      return go();
    }
    // `--continue` commits the same way, but drops comment lines.
    const message = path.join(directory, "MERGE_MSG");
    await cutConflictNotes(message);
    if (kind === "merge") {
      await cutSignatureNotes(git, message);
    } else if (kind === "revert") {
      await cutMessage(message, (text) => text.replace(REVERT_REQUEST, ""));
    }
    await runGit(git, ["commit", "--no-edit", "--no-verbose", "--cleanup=verbatim"], binary);
    return (await loadOperation(git)) === null ? undefined : go();
  }
  const state = path.join(directory, "rebase-merge");
  // Git leaves the combined message behind when the last commit of a group stopped. Only the
  // list of the commits folded so far, empty after a skip, says that this stop is in a group.
  const folded = await readOptional(path.join(state, "current-fixups"));
  const squash = folded ? await readOptional(path.join(state, "message-squash")) : null;
  const todo = path.join(state, "git-rebase-todo");
  const rest = await readFile(todo, "latin1").catch(() => null);
  restore = await leaveOutStopped(git, state, resolution === "skip");
  // Git's own notes do no harm in a message that is still to be set. Taking them out would leave
  // nothing to commit of messages in which every line starts like a comment.
  const cleans = squash !== null && !SETS_MESSAGE.test(rest ?? "");
  if (resolution === "skip" || cleans || rest === null) {
    return go(await withoutNotes(git, squash));
  }
  // Recent Git, 2.47 for one, lists the conflicted files here too.
  await cutConflictNotes(path.join(state, "message"));
  if (!SQUASHES.test(rest)) {
    return go(AS_IS);
  }
  // A rebase begun in a terminal can still have squashes to do, whose notes Git must take out
  // again. So Git is stopped once more after the commit, and goes on with other settings.
  const stop = "break\n";
  await writeFile(todo, stop + rest, "latin1");
  try {
    await go(AS_IS);
  } catch (error) {
    if ((await readFile(todo, "latin1").catch(() => "")).startsWith(stop)) {
      await writeFile(todo, rest, "latin1");
    }
    throw error;
  }
  return go(await withoutNotes(git, null));
}

export async function rebaseBranch(
  git: SimpleGit,
  branch: string,
  onto: string,
  expectedHead: string,
  binary: string
) {
  await requireIdle(git);
  await requireCurrentBranch(git, branch, expectedHead);
  const target = await resolveCommit(git, onto);
  await protectFromRebase(git, target);
  await withRecoveryEditor(
    git,
    [...ONLY_THIS_BRANCH, "rebase", "--rebase-merges", "--no-autostash", target],
    binary
  );
}

/** `message` with only its whitespace cleaned up, as Git does for a message from an editor. */
function tidy(message: string) {
  return message
    .replace(/[ \t\v\f\r]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/^\n+|\n+$/g, "");
}

/**
 * Run `plan`. Every message the plan sets is kept as typed apart from surrounding whitespace,
 * lines that start like a comment included. A Reword is Git's own where that loses nothing of
 * the message, and runs the commit hooks; every other message is set by amending the commit, as
 * `amendedMessages` describes, without the hooks.
 *
 * With `messageOnly` the plan rewords one commit and picks the rest. That message is always set
 * by amending, with the hooks, and Git keeps the other commits' messages exactly, whatever
 * `commit.cleanup` says. No file changes, so when the message is refused there is nothing to
 * resolve: the rebase is aborted, and the branch is where it was.
 */
export async function interactiveRebase(
  git: SimpleGit,
  plan: RebasePlan,
  binary: string,
  messageOnly = false
) {
  await requireIdle(git);
  await requireCurrentBranch(git, plan.branch, plan.head);
  const original = await loadRebasePlan(git, plan.base);
  const expected = new Set(original.entries.map((entry) => entry.hash));
  if (
    plan.entries.length !== expected.size ||
    new Set(plan.entries.map((entry) => entry.hash)).size !== expected.size ||
    plan.entries.some(
      (entry) =>
        !expected.has(entry.hash) ||
        !["pick", "reword", "squash", "fixup", "drop"].includes(entry.action)
    )
  ) {
    throw new Error(l10n.t("The rebase plan no longer matches the branch. Reload the plan."));
  }
  const retained = plan.entries.filter((entry) => entry.action !== "drop");
  if (
    retained.length === 0 ||
    retained[0]?.action === "squash" ||
    retained[0]?.action === "fixup"
  ) {
    throw new Error(
      l10n.t("Keep at least one commit. The first retained commit cannot be squashed.")
    );
  }
  if (
    plan.entries.some(
      (entry) =>
        entry.action === "reword" && (!entry.message.trim() || entry.message.includes("\0"))
    )
  ) {
    throw new Error(l10n.t("Each reworded commit needs a nonempty message."));
  }
  if (
    squashGroups(plan.entries).some((group) => {
      const message = group[0]!.squashMessage ?? combinedMessage(group);
      return !message.trim() || message.includes("\0");
    })
  ) {
    throw new Error(l10n.t("Each combined commit needs a nonempty message."));
  }
  if (!(await git.status()).isClean()) {
    throw new Error(l10n.t("Commit or stash your changes before rebasing."));
  }
  const untouched = untouchedPicks(plan, original);
  await protectFromPlan(git, plan, untouched);
  const directory = await helperDirectory(git);
  // A rebase aborted in a terminal left its files here, such as what refused one of its messages.
  await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  await mkdir(directory, { recursive: true });
  const amended = amendedMessages(
    plan.entries,
    original.entries,
    {
      hash: plan.base,
      action: "pick",
      message: await git.raw(["log", "-1", "--format=%B", plan.base, "--"])
    },
    messageOnly ? (entry) => entry.action === "reword" : await losesMessage(git, plan.entries)
  );
  // Git combines the messages of the other groups, and writes notes of its own in them.
  const combines = squashGroups(plan.entries).some(([first]) => !amended.has(first!.hash));
  await writeFile(
    path.join(directory, "plan.json"),
    JSON.stringify({
      ...plan,
      entries: plan.entries.map((entry) => ({ ...entry, message: tidy(entry.message) })),
      hooks: messageOnly,
      marks: true,
      amend: Object.fromEntries(amended),
      others: Object.fromEntries(
        foldedRuns(plan.entries).map((run) => [run[0]!.hash, othersMessage(run)])
      )
    }),
    { mode: 0o600 }
  );
  await writeFile(path.join(directory, "todo"), todoList(plan.entries, amended, untouched), {
    mode: 0o600
  });
  // Where a run starts that has no line of its own to note it: with the last commit Git keeps.
  await writeFile(
    path.join(directory, "before"),
    plan.entries[untouched - 2]?.hash ?? original.base,
    { mode: 0o600 }
  );
  await writeFile(path.join(directory, "editor.cjs"), EDITOR, { mode: 0o600 });
  try {
    await runWithHelpers(
      git,
      [
        ...ONLY_THIS_BRANCH,
        "-c",
        "rebase.abbreviateCommands=false",
        // A message whose amend failed, as when a signing key was not touched in time, is set
        // on Continue. Git remembers this with the rebase; without it, Continue would drop it.
        "-c",
        "rebase.rescheduleFailedExec=true",
        ...(messageOnly ? ["-c", "commit.cleanup=verbatim"] : []),
        ...(combines ? await withoutNotes(git, null) : []),
        "rebase",
        "--interactive",
        "--no-autostash",
        "--no-autosquash",
        "--keep-empty",
        plan.base
      ],
      binary,
      editorEnvironment(directory)
    );
  } catch (error) {
    if (!messageOnly || (await loadOperation(git))?.kind !== "rebase") {
      throw error;
    }
    // What the hook or the signing program said, without Git's advice to continue the rebase.
    const refusal = await readOptional(path.join(directory, "refusal"));
    await withRecoveryEditor(git, ["rebase", "--abort"], binary);
    throw refusal ? new Error(refusal, { cause: error }) : error;
  } finally {
    await finishRebaseHelpers(git);
  }
}
