import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import { runRepositoryAction } from "@/backend/actions/repository";
import { createGit } from "@/backend/gitClient";
import { loadRewordPlan } from "@/backend/queries/editCommit";
import { loadBatchPlan } from "@/backend/queries/history";
import { loadOperation } from "@/backend/queries/operation";
import { loadRebasePlan } from "@/backend/queries/repository";
import type { RebaseEntry, RepositoryAction } from "@/backend/types";
import { combinedMessage, squashGroups } from "@/shared/squashGroups";

import { freshRepo } from "@tests/backend/helpers";
import { knowsReftable } from "@tests/backend/sandbox";

const repo = freshRepo((folder) => {
  execFileSync("git", ["config", "rerere.enabled", "false"], { cwd: folder });
});
const git = () => createGit(repo(), "git");
const read = (args: string[], env: Record<string, string> = {}) =>
  execFileSync("git", args, { cwd: repo(), stdio: "pipe", env: { ...process.env, ...env } })
    .toString()
    .trim();
const run = (action: RepositoryAction) => runRepositoryAction(git(), action);
const head = () => read(["rev-parse", "HEAD"]);
/** The message as Branchwise shows it: in UTF-8, whatever the commit is stored in. */
const message = (revision = "HEAD") => {
  const utf8 = ["-c", "i18n.logOutputEncoding=UTF-8"];
  return read([...utf8, "log", "-1", "--no-show-signature", "--format=%B", revision]);
};
/** Every message in `range`, the newest commit's first. */
const messages = (range: string) =>
  read(["log", "--format=%x00%B", range])
    .split("\0")
    .slice(1)
    .map((text) => text.trimEnd());
const subjects = (range = "HEAD") => read(["log", "--format=%s", range]);
const helpers = () => path.join(repo(), ".git", "branchwise-rebase");

function write(file: string, contents: string) {
  fs.writeFileSync(path.join(repo(), file), contents);
}
/** Commit `contents` as `file` with exactly `text` for a message, whatever is configured. */
function commit(file: string, contents: string, text = contents) {
  write(file, contents);
  read(["add", "--", file]);
  read(["commit", "--cleanup=verbatim", "-m", text]);
  return head();
}
function hook(name: string, script: string) {
  write(path.join(".git", "hooks", name), `#!/bin/sh\n${script}\n`);
  fs.chmodSync(path.join(repo(), ".git", "hooks", name), 0o755);
}
/** Configure a stand-in for gpg that signs, running `script` first. */
function signing(script = "") {
  write(
    path.join(".git", "gpg.sh"),
    `#!/bin/sh\n${script}\ncat >/dev/null\nprintf '[GNUPG:] SIG_CREATED \\n' >&2\nprintf -- '-----BEGIN PGP SIGNATURE-----\\nx\\n-----END PGP SIGNATURE-----\\n'\n`
  );
  fs.chmodSync(path.join(repo(), ".git", "gpg.sh"), 0o755);
  read(["config", "gpg.program", path.join(repo(), ".git", "gpg.sh").replaceAll("\\", "/")]);
  read(["config", "commit.gpgSign", "true"]);
}
/** Resolve the conflict in `file` with `contents`, or with HEAD's version, and go on. */
async function recover(
  resolution: "continue" | "skip" | "abort",
  resolved?: { file?: string; contents: string | null }
) {
  if (resolved !== undefined) {
    const { file = "f", contents } = resolved;
    if (contents === null) {
      read(["checkout", "--ours", "--", file]);
    } else {
      write(file, contents);
    }
    read(["add", "--", file]);
  }
  const operation = await loadOperation(git());
  await run({ kind: "recover", operation: operation!, resolution });
}
/** A branch `topic` whose one commit, with message `text`, conflicts with `main`. */
function diverge(text: string) {
  read(["checkout", "-q", "-b", "topic"]);
  const picked = commit("f", "topic", text);
  read(["checkout", "-q", "main"]);
  commit("f", "main", "main change");
  return picked;
}
async function rebaseTopic() {
  read(["checkout", "-q", "topic"]);
  await expect(
    run({ kind: "rebase", branch: "topic", onto: "main", expectedHead: head() })
  ).rejects.toThrow();
}
async function interactive(
  base: string,
  change: (entries: RebaseEntry[]) => RebaseEntry[] | undefined | void
) {
  const plan = await loadRebasePlan(git(), base);
  plan.entries = change(plan.entries) ?? plan.entries;
  await run({ kind: "interactiveRebase", plan });
}

/** What people set so that Git keeps the lines it would take for comments, or some of them. */
const SETTINGS = [
  ["core.commentChar", ";"],
  ["core.commentChar", "auto"],
  ["commit.cleanup", "whitespace"],
  ["commit.cleanup", "verbatim"],
  ["commit.cleanup", "scissors"],
  ["commit.cleanup", "strip"]
] as const;

describe("continuing after a conflict", () => {
  const text = "#123 Fix the parser\n\n## Why\n; because";

  it("keeps every line of a rebased commit's message", async () => {
    diverge(text);
    await rebaseTopic();
    await recover("continue", { contents: "resolved" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe(text);
    expect(subjects()).toBe("#123 Fix the parser\nmain change\ninit");
  });

  it("adds no blank line to the end of the message", async () => {
    const ending = () => execFileSync("git", ["cat-file", "commit", "HEAD"], { cwd: repo() });
    const picked = diverge("Fix the parser");
    await rebaseTopic();
    await recover("continue", { contents: "resolved" });
    expect(ending().toString()).toMatch(/\n\nFix the parser\n$/);

    read(["checkout", "-q", "main"]);
    expect(() => read(["cherry-pick", picked])).toThrow();
    await recover("continue", { contents: "picked" });
    expect(ending().toString()).toMatch(/\n\nFix the parser\n$/);
  });

  it("keeps what follows a line that Git cuts a message at when it shows the changes", async () => {
    const cut = "Fix\n\n# ------------------------ >8 ------------------------\nbelow";
    const picked = diverge(cut);
    read(["config", "commit.verbose", "true"]);
    await rebaseTopic();
    await recover("continue", { contents: "resolved" });
    expect(message()).toBe(cut);

    read(["checkout", "-q", "main"]);
    expect(() => read(["cherry-pick", picked])).toThrow();
    await recover("continue", { contents: "picked" });
    expect(message()).toBe(cut);

    const base = head();
    commit("a", "a");
    commit("b", "b");
    await interactive(base, ([a, b]) => [
      { ...a!, action: "reword", message: cut },
      { ...b!, action: "squash", message: "b" }
    ]);
    expect(messages(`${base}..`)).toEqual([`${cut}\n\nb`]);
  });

  it("can finish when the whole message is a subject that starts like a comment", async () => {
    diverge("#123 Fix the parser");
    await rebaseTopic();
    await recover("continue", { contents: "resolved" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe("#123 Fix the parser");
  });

  it("can finish a commit that has no message", async () => {
    diverge("none");
    read(["checkout", "-q", "topic"]);
    read(["commit", "-q", "--amend", "--allow-empty-message", "-m", ""]);
    const picked = head();
    await rebaseTopic();
    await recover("continue", { contents: "resolved" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe("");
    expect(read(["show", "HEAD:f"])).toBe("resolved");

    read(["checkout", "-q", "main"]);
    expect(() => read(["cherry-pick", "--allow-empty-message", picked])).toThrow();
    await recover("continue", { contents: "picked" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe("");
    expect(read(["show", "HEAD:f"])).toBe("picked");
  });

  it("keeps a picked message in its own encoding", async () => {
    read(["config", "i18n.commitEncoding", "ISO-8859-1"]);
    read(["checkout", "-q", "-b", "topic"]);
    write("f", "topic");
    fs.writeFileSync(path.join(repo(), ".git", "text"), Buffer.from("Gr\xf6\xdfe\n", "latin1"));
    read(["commit", "-q", "-a", "-F", path.join(repo(), ".git", "text")]);
    const picked = head();
    read(["checkout", "-q", "main"]);
    commit("f", "main");
    expect(() => read(["cherry-pick", picked])).toThrow();
    await recover("continue", { contents: "resolved" });
    expect(message()).toBe("Größe");
  });

  it("leaves out what Git notes about the signature of a merged tag", async () => {
    signing();
    diverge("topic change");
    read(["tag", "-s", "--cleanup=verbatim", "-m", "#1 (à)\n\n# notes à\n", "v1", "topic"]);
    expect(() => read(["merge", "v1"])).toThrow();
    // A hook that refuses the commit once has the message gone through twice.
    hook("pre-commit", "exit 1");
    await expect(recover("continue", { contents: "resolved" })).rejects.toThrow();
    fs.rmSync(path.join(repo(), ".git", "hooks", "pre-commit"));
    await recover("continue");
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe("Merge tag 'v1'\n\n#1 (à)\n\n# notes à");
  });

  it("leaves out Git's request to say why a commit is reverted", async () => {
    read(["config", "revert.reference", "true"]);
    commit("f", "changed", "change");
    commit("f", "changed again", "another change");
    expect(() => read(["revert", "--no-edit", "HEAD^"])).toThrow();
    await recover("continue", { contents: "resolved" });
    expect(message()).toMatch(/^This reverts commit \w+ \(change, .*\)\.$/);
  });

  it("knows Git's own notes by a comment string that ends in a space", async () => {
    const picked = diverge(text);
    // Git before 2.45 has no such setting and writes `#`.
    read(["config", "core.commentString", "// "]);
    expect(() => read(["cherry-pick", picked])).toThrow();
    await recover("continue", { contents: "picked" });
    expect(message()).toBe(text);
  });

  it.runIf(knowsReftable)("keeps every line where the refs are in a reftable", async () => {
    fs.rmSync(path.join(repo(), ".git"), { recursive: true, force: true });
    read(["init", "-q", "--ref-format=reftable", "-b", "main"]);
    read(["config", "user.name", "T"]);
    read(["config", "user.email", "t@t.com"]);
    read(["config", "commit.gpgSign", "false"]);
    commit("f", "x", "init");
    const picked = diverge(text);
    expect(() => read(["cherry-pick", picked])).toThrow();
    await recover("continue", { contents: "picked" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe(text);

    const reverted = commit("f", "first", "second change");
    commit("f", "second");
    expect(() => read(["revert", "--no-edit", reverted])).toThrow();
    await recover("continue", { contents: "reverted" });
    expect(message()).toBe(`Revert "second change"\n\nThis reverts commit ${reverted}.`);
  });

  it("goes on with a sequence of cherry-picks, and leaves Git's own notes to Git", async () => {
    read(["checkout", "-q", "-b", "topic"]);
    const picks = [
      commit("f", "one", "#1 one"),
      commit("a", "a", "#2 clean"),
      commit("f", "two", "#3 two"),
      commit("b", "b", "last")
    ];
    read(["checkout", "-q", "main"]);
    const start = commit("f", "main", "main change");
    const plan = await loadBatchPlan(git(), picks);
    await expect(
      run({ kind: "batch", operation: "cherry-pick", plan, mainline: 1 })
    ).rejects.toThrow();
    await expect(recover("continue", { contents: "first" })).rejects.toThrow();
    // The next stop is one another program can finish: its notes are ordinary comment lines.
    expect(fs.readFileSync(path.join(repo(), ".git", "MERGE_MSG"), "utf8")).toBe(
      "#3 two\n\n# Conflicts:\n#\tf\n"
    );
    await recover("continue", { contents: "second" });
    expect(await loadOperation(git())).toBeNull();
    expect(subjects(`${start}..`)).toBe("last\n#3 two\n#2 clean\n#1 one");
  });

  it("can still abort a sequence of cherry-picks after continuing it once", async () => {
    read(["checkout", "-q", "-b", "topic"]);
    const picks = [commit("f", "one"), commit("f", "two")];
    read(["checkout", "-q", "main"]);
    const start = commit("f", "main");
    expect(() => read(["cherry-pick", ...picks])).toThrow();
    await expect(recover("continue", { contents: "first" })).rejects.toThrow();
    await recover("abort");
    expect(head()).toBe(start);
  });

  it("goes on after the resolution was committed by hand", async () => {
    read(["checkout", "-q", "-b", "topic"]);
    const picks = [commit("f", "one"), commit("a", "a", "later")];
    read(["checkout", "-q", "main"]);
    commit("f", "main");
    expect(() => read(["cherry-pick", ...picks])).toThrow();
    write("f", "resolved");
    read(["commit", "-q", "-a", "-m", "by hand"]);
    await recover("continue");
    expect(await loadOperation(git())).toBeNull();
    expect(subjects()).toBe("later\nby hand\nmain\ninit");
  });

  it("keeps the first message where a Fixup folded into it conflicted", async () => {
    const base = head();
    commit("f", "one", "#12 one\n\n# heading\nbody");
    commit("f", "two", "two");
    commit("f", "three", "three");
    await expect(
      interactive(base, ([one, two, three]) => [one!, { ...three!, action: "fixup" }, two!])
    ).rejects.toThrow();
    await expect(recover("continue", { contents: "three" })).rejects.toThrow();
    await recover("continue", { contents: "two" });
    expect(await loadOperation(git())).toBeNull();
    expect(message("HEAD^")).toBe("#12 one\n\n# heading\nbody");
    expect(message()).toBe("two");
  });

  it.each([
    ["Squash that conflicted", "squash", "continue", "one\n\ntwo"],
    ["Fixup that conflicted", "fixup", "continue", "one"],
    ["Squash that was skipped", "squash", "skip", "one"]
  ] as const)("keeps every line of a Pick after a %s", async (_, action, resolution, first) => {
    const base = head();
    commit("f", "unwanted");
    commit("g", "one", "one");
    commit("f", "two", "two");
    commit("f", "three", "#3 three");
    commit("f", "four", "#4 four\n\n# heading\nbody");
    await expect(
      interactive(base, ([unwanted, one, two, ...rest]) => [
        { ...unwanted!, action: "drop" },
        one!,
        { ...two!, action },
        ...rest
      ])
    ).rejects.toThrow();
    await expect(recover(resolution, { contents: "2" })).rejects.toThrow();
    await expect(recover("continue", { contents: "3" })).rejects.toThrow();
    await recover("continue", { contents: "4" });
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual(["#4 four\n\n# heading\nbody", "#3 three", first]);
  });

  it.each([
    ["fixup", "#12 one"],
    ["squash", "#12 one\n\n#13 three"]
  ] as const)(
    "can finish a %s into a message in which every line starts like a comment",
    async (action, expected) => {
      const base = head();
      commit("f", "one", "#12 one");
      commit("f", "two", "two");
      commit("f", "three", "#13 three");
      commit("g", "four");
      await expect(
        interactive(base, ([one, two, three, four]) => [
          one!,
          { ...three!, action },
          { ...two!, action: "drop" },
          { ...four!, action: "fixup" }
        ])
      ).rejects.toThrow();
      await recover("continue", { contents: "three" });
      expect(await loadOperation(git())).toBeNull();
      expect(messages(`${base}..`)).toEqual([expected]);
    }
  );

  describe("a rebase started in a terminal that still has a squash to do", () => {
    /** Rebase the four commits of `topic` onto a conflicting `main`, as `todo` arranges them. */
    function start(todo: (commits: string[]) => string[]) {
      read(["checkout", "-q", "-b", "topic"]);
      const commits = [
        commit("f", "a", "#1 a\n\n# why\nbody"),
        commit("g", "g", "g"),
        commit("g", "h", "h"),
        commit("g", "i", "i")
      ];
      read(["checkout", "-q", "main"]);
      commit("f", "main", "main change");
      read(["checkout", "-q", "topic"]);
      const file = path.join(repo(), ".git", "todo");
      fs.writeFileSync(file, todo(commits).join("\n") + "\n");
      const env = { GIT_SEQUENCE_EDITOR: `cp '${file}'`, GIT_EDITOR: "true" };
      expect(() => read(["rebase", "-i", "main"], env)).toThrow();
    }

    it.each([
      ["core.commentChar", "#"],
      ["core.commentChar", "auto"],
      ["commit.cleanup", "verbatim"],
      ["commit.cleanup", "scissors"]
    ])("keeps the stopped message and adds none of Git's notes with %s=%s", async (key, value) => {
      read(["config", key, value]);
      start(([a, g, h, i]) => [`pick ${a}`, `pick ${g}`, `squash ${i}`, `pick ${h}`]);
      await expect(recover("continue", { contents: "resolved" })).rejects.toThrow();
      expect(message("HEAD^")).toBe("#1 a\n\n# why\nbody");
      await expect(recover("continue", { file: "g", contents: "i" })).rejects.toThrow();
      await recover("continue", { file: "g", contents: "h" });
      expect(await loadOperation(git())).toBeNull();
      expect(messages("main..")).toEqual(["h", "g\n\ni", "#1 a\n\n# why\nbody"]);
    });

    it("puts the plan back when the stopped commit is refused", async () => {
      start(([a, g, h, i]) => [`pick ${a}`, `pick ${g}`, `squash ${h}`, `pick ${i}`]);
      const todo = path.join(repo(), ".git", "rebase-merge", "git-rebase-todo");
      const before = fs.readFileSync(todo, "utf8");
      hook("prepare-commit-msg", "echo refused >&2; exit 1");
      await expect(recover("continue", { contents: "resolved" })).rejects.toThrow(/refused/);
      expect(fs.readFileSync(todo, "utf8")).toBe(before);
      fs.rmSync(path.join(repo(), ".git", "hooks", "prepare-commit-msg"));
      await recover("continue");
      expect(await loadOperation(git())).toBeNull();
      expect(subjects("main..")).toBe("i\ng\n#1 a");
    });
  });

  describe.each(SETTINGS)("with %s=%s", (key, value) => {
    it("keeps the message of a rebased, a picked, a reverted and a merged commit", async () => {
      read(["config", key, value]);
      const picked = diverge(text);
      await rebaseTopic();
      await recover("continue", { contents: "resolved" });
      expect(message()).toBe(text);

      read(["checkout", "-q", "main"]);
      expect(() => read(["cherry-pick", picked])).toThrow();
      await recover("continue", { contents: "picked" });
      expect(message()).toBe(text);

      const reverted = commit("f", "first", "second change");
      commit("f", "second");
      expect(() => read(["revert", "--no-edit", reverted])).toThrow();
      await recover("continue", { contents: "reverted" });
      expect(message()).toBe(`Revert "second change"\n\nThis reverts commit ${reverted}.`);

      expect(() => read(["merge", picked, "-m", text])).toThrow();
      await recover("continue", { contents: "merged" });
      expect(message()).toBe(text);
      expect(await loadOperation(git())).toBeNull();
    });

    it("leaves none of Git's notes when the last Fixup of several is skipped", async () => {
      read(["config", key, value]);
      const base = head();
      commit("a", "a", "a");
      commit("b", "b", "b");
      commit("f", "one", "one");
      commit("f", "two", "two");
      await expect(
        interactive(base, ([a, b, one, two]) => [
          a!,
          { ...b!, action: "fixup" },
          { ...two!, action: "fixup" },
          { ...one!, action: "drop" }
        ])
      ).rejects.toThrow();
      await recover("skip");
      expect(await loadOperation(git())).toBeNull();
      expect(read(["log", "--format=%B", `${base}..`])).toBe("a");
    });
  });
});

describe("a commit of which nothing is left to apply", () => {
  const batch = async (operation: "cherry-pick" | "revert", commits: string[]) =>
    run({ kind: "batch", operation, plan: await loadBatchPlan(git(), commits), mainline: 0 });

  it("is passed by Continue in a revert, and by Skip in a cherry-pick", async () => {
    commit("f", "changed", "change");
    const change = head();
    commit("f", "x", "undone by hand");
    const other = commit("g", "g", "other");
    await expect(batch("revert", [change, other])).rejects.toThrow();
    await recover("continue");
    expect(await loadOperation(git())).toBeNull();
    expect(subjects()).toBe('Revert "other"\nother\nundone by hand\nchange\ninit');

    read(["reset", "-q", "--hard", other]);
    await expect(batch("cherry-pick", [other, change])).rejects.toThrow();
    await expect(recover("continue")).rejects.toThrow(/empty/);
    await recover("skip");
    expect(await loadOperation(git())).toBeNull();
    expect(subjects()).toBe("change\nother\nundone by hand\nchange\ninit");
  });

  it("is passed by Continue in a rebase, with the messages after it as they are", async () => {
    const base = head();
    commit("f", "changed", "change");
    commit("f", "x", "undone by hand");
    commit("g", "g", "#1 other");
    await expect(
      interactive(base, ([change, undone, other]) => [
        { ...change!, action: "drop" },
        undone!,
        other!
      ])
    ).rejects.toThrow();
    await recover("continue");
    expect(await loadOperation(git())).toBeNull();
    expect(subjects(`${base}..`)).toBe("#1 other");
  });
});

describe("a combined message", () => {
  it.each(SETTINGS)("holds only what was offered with %s=%s", async (key, value) => {
    read(["config", key, value]);
    const base = head();
    commit("a", "a");
    commit("b", "b");
    await interactive(base, ([a, b]) => [a!, { ...b!, action: "squash" }]);
    expect(messages(`${base}..`)).toEqual(["a\n\nb"]);
  });

  it("is the one shown when a message was typed before its commit became a Squash", async () => {
    const base = head();
    commit("a", "first");
    commit("b", "second");
    let shown = "";
    await interactive(base, ([a, b]) => {
      const entries: RebaseEntry[] = [
        { ...a!, message: "first, explained better" },
        { ...b!, action: "squash", message: "second, explained better" }
      ];
      shown = combinedMessage(squashGroups(entries)[0]!);
      return entries;
    });
    expect(shown).toBe("first, explained better\n\nsecond, explained better");
    expect(messages(`${base}..`)).toEqual([shown]);
  });

  it("leaves out the subject of a squash! commit, as Git does", async () => {
    const texts = [
      "first\n\nbody",
      "squash! first\n\n#12 more",
      "squash! first",
      "squash! first\nwrapped\n  \nlast\n\nsquash! not a subject"
    ];
    const base = head();
    texts.forEach((text, index) => commit(`f${index}`, "x", text));
    const { entries: group } = await loadRebasePlan(git(), base);
    group.slice(1).forEach((entry) => {
      entry.action = "squash";
    });
    expect(combinedMessage(group)).toBe(
      "first\n\nbody\n\n#12 more\n\nlast\n\nsquash! not a subject"
    );
    await interactive(base, () => group);
    expect(messages(`${base}..`)).toEqual([combinedMessage(group)]);
  });

  it.each([["user.name", "T"] as const, ...SETTINGS])(
    "is Git's own where only Git can read the messages, with %s=%s",
    async (key, value) => {
      // Imports can leave commits with Latin-1 text that name no encoding. Git takes it for that.
      const base = head();
      const latin1 = (file: string, text: string) => {
        commit(file, file);
        const [header] = read(["cat-file", "commit", "HEAD"]).split("\n\n");
        fs.writeFileSync(
          path.join(repo(), ".git", "raw"),
          Buffer.from(`${header}\n\n${text}\n`, "latin1")
        );
        read(["reset", "-q", "--soft", read(["hash-object", "-t", "commit", "-w", ".git/raw"])]);
      };
      latin1("a", "Größe");
      latin1("b", "Länge");
      read(["config", key, value]);
      await interactive(base, ([a, b]) => [a!, { ...b!, action: "squash" }]);
      expect(messages(`${base}..`)).toEqual(["Größe\n\nLänge"]);
    }
  );

  it("is refused before anything happens when it would be empty", async () => {
    const base = head();
    read(["commit", "--allow-empty", "--allow-empty-message", "-m", ""]);
    commit("a", "a", "squash! something");
    const tip = head();
    await expect(
      interactive(base, ([empty, a]) => [empty!, { ...a!, action: "squash" }])
    ).rejects.toThrow(/nonempty message/);
    expect(head()).toBe(tip);
    expect(await loadOperation(git())).toBeNull();
  });

  it("is set on Continue when the first try fails, as when a signing key times out", async () => {
    const base = head();
    commit("a", "a");
    commit("b", "b");
    // The folded commit is signed; the amend after it is refused once.
    signing(
      "n=$(cat .git/n 2>/dev/null || echo 0); n=$((n+1)); echo $n >.git/n\n[ $n = 2 ] && { echo timed out >&2; exit 1; }"
    );
    await expect(
      interactive(base, ([a, b]) => [
        { ...a!, squashMessage: "carefully written" },
        { ...b!, action: "squash" }
      ])
    ).rejects.toThrow(/gpg/);
    expect((await loadOperation(git()))?.kind).toBe("rebase");
    await recover("continue");
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual(["carefully written"]);
    expect(fs.existsSync(helpers())).toBe(false);
  });
});

describe.each([
  ["skipped", "skip"],
  ["resolved to nothing", "continue"]
] as const)("a commit with a message to set that is %s", (_, resolution) => {
  const leave = () =>
    resolution === "skip" ? recover("skip") : recover("continue", { contents: null });

  it("leaves the message of the pushed commit before it alone", async () => {
    const base = commit("g", "pushed", "already pushed");
    commit("f", "one");
    commit("f", "two");
    commit("h", "three");
    await expect(
      interactive(base, ([one, two, three]) => [
        { ...one!, action: "drop" },
        { ...two!, action: "reword", message: "#12 two" },
        three!
      ])
    ).rejects.toThrow();
    await leave();
    expect(await loadOperation(git())).toBeNull();
    expect(subjects()).toBe("three\nalready pushed\ninit");
    expect(read(["merge-base", base, "HEAD"])).toBe(base);
  });

  it("leaves the message the user wrote out of the commit its Squash folds into", async () => {
    const base = head();
    commit("k", "k", "keep me");
    commit("f", "one");
    commit("f", "two");
    commit("h", "three");
    await expect(
      interactive(base, ([keep, one, two, three]) => [
        keep!,
        { ...one!, action: "drop" },
        { ...two!, squashMessage: "two and three" },
        { ...three!, action: "squash" }
      ])
    ).rejects.toThrow();
    await leave();
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual(["keep me\n\nthree"]);
    expect(read(["show", "HEAD:h"])).toBe("three");
  });

  it.each([
    ["is left out of the message offered with it", {}, "first\n\nlast"],
    ["stays in the message the user wrote", { squashMessage: "all in one" }, "all in one"]
  ])("%s", async (__, written, expected) => {
    // Without its first commit, the Squash after it does not apply as it is.
    const base = head();
    commit("f", "first");
    commit("f", "unwanted");
    commit("f", "conflicts");
    commit("g", "last");
    await expect(
      interactive(base, ([first, unwanted, conflicts, last]) => [
        { ...first!, ...written },
        { ...unwanted!, action: "drop" },
        { ...conflicts!, action: "squash" },
        { ...last!, action: "squash" }
      ])
    ).rejects.toThrow();
    await leave();
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual([expected]);
    expect(read(["show", "HEAD:f"])).toBe("first");
  });

  it.each([
    ["the commit", "keep me\n\nthree"],
    ["the pushed commit", "already pushed\n\nthree"]
  ])("adds the messages of the rest of its group to %s before it", async (kind, combined) => {
    const pushed = commit("g", "pushed", "already pushed");
    if (kind === "the commit") {
      commit("k", "k", "keep me");
    }
    commit("f", "one");
    commit("f", "two");
    commit("h", "three");
    commit("i", "four", "fixup! two");
    await expect(
      interactive(pushed, (entries) => {
        const [one, two, three, four] = entries.slice(-4);
        return [
          ...entries.slice(0, -4),
          { ...one!, action: "drop" },
          two!,
          { ...three!, action: "squash" },
          { ...four!, action: "fixup" }
        ];
      })
    ).rejects.toThrow();
    await leave();
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe(combined);
    expect(message("HEAD^")).toBe(kind === "the commit" ? "already pushed" : "init");
    expect(read(["show", "HEAD:h"])).toBe("three");
  });

  it.each([
    ["continue", "pushed", "#12 pushed"],
    ["continue", "earlier", "#12 earlier\n\n# heading\nbody"],
    ["skip", "pushed", "#12 pushed\n\n# heading\nbody"],
    ["skip", "earlier", "#12 earlier"]
  ] as const)(
    "keeps every line of the message its Fixups fold into (%s, %s)",
    async (last, kind, text) => {
      const pushed = commit("g", "pushed", kind === "pushed" ? text : "already pushed");
      if (kind === "earlier") {
        commit("k", "k", text);
      }
      commit("f", "one");
      commit("f", "two");
      commit("h", "three");
      commit("f", "four");
      commit("i", "five");
      await expect(
        interactive(pushed, (entries) => {
          const [one, two, three, four, five] = entries.slice(-5);
          return [
            ...entries.slice(0, -5),
            { ...one!, action: "drop" },
            two!,
            { ...three!, action: "fixup" },
            { ...four!, action: "fixup" },
            five!
          ];
        })
      ).rejects.toThrow();
      await expect(leave()).rejects.toThrow();
      await recover(last, last === "skip" ? undefined : { contents: "resolved" });
      expect(await loadOperation(git())).toBeNull();
      expect(message()).toBe("five");
      expect(message("HEAD^")).toBe(text);
      expect(read(["show", "HEAD^:h"])).toBe("three");
    }
  );

  it("leaves the pushed commit before it alone when the rest is skipped in a terminal", async () => {
    const base = commit("g", "pushed", "already pushed");
    commit("f", "one");
    commit("f", "two");
    commit("f", "three");
    await expect(
      interactive(base, ([one, two, three]) => [
        { ...one!, action: "drop" },
        two!,
        { ...three!, action: "squash" }
      ])
    ).rejects.toThrow();
    await expect(leave()).rejects.toThrow();
    read(["rebase", "--skip"], { GIT_EDITOR: "true" });
    expect(await loadOperation(git())).toBeNull();
    expect(head()).toBe(base);
  });

  it("keeps its message when Git refuses that and something is left of it after all", async () => {
    const base = head();
    commit("f", "first");
    commit("f", "unwanted");
    commit("f", "conflicts");
    await expect(
      interactive(base, ([first, unwanted, conflicts]) => [
        first!,
        { ...unwanted!, action: "drop" },
        { ...conflicts!, action: "squash" }
      ])
    ).rejects.toThrow();
    // Git skips nothing while another program holds the index, and does not go on while there
    // are changes that are not staged.
    const lock = path.join(repo(), ".git", "index.lock");
    if (resolution === "skip") {
      fs.writeFileSync(lock, "");
    } else {
      read(["reset", "-q"]);
    }
    await expect(recover(resolution)).rejects.toThrow();
    fs.rmSync(lock, { force: true });
    await recover("continue", { contents: "resolved" });
    expect(messages(`${base}..`)).toEqual(["first\n\nconflicts"]);
    expect(read(["show", "HEAD:f"])).toBe("resolved");
  });

  it("does not stop later commits from getting theirs", async () => {
    const base = head();
    commit("f", "one");
    commit("f", "two");
    commit("g", "g");
    commit("h", "h");
    await expect(
      interactive(base, ([one, two, g, h]) => [
        { ...one!, action: "drop" },
        { ...two!, action: "reword", message: "#12 two" },
        { ...g!, squashMessage: "#13 g and h" },
        { ...h!, action: "squash" }
      ])
    ).rejects.toThrow();
    await leave();
    expect(subjects(`${base}..`)).toBe("#13 g and h");
  });
});

describe("the group of a commit that was skipped in a terminal", () => {
  /** Stops at `two`, which `three` and `four` are squashed into. Only `four` conflicts then. */
  async function stopped(text = "already pushed") {
    commit("g", "pushed", text);
    const base = head();
    commit("f", "one");
    commit("f", "two");
    commit("h", "three");
    commit("f", "four");
    await expect(
      interactive(base, ([one, two, three, four]) => [
        { ...one!, action: "drop" },
        two!,
        { ...three!, action: "squash" },
        { ...four!, action: "squash" }
      ])
    ).rejects.toThrow();
    expect(() => read(["rebase", "--skip"])).toThrow();
  }

  it.each([
    ["resolved", "continue", "\n\nfour"],
    ["skipped", "skip", ""]
  ] as const)("keeps its other messages when the next stop is %s", async (_, how, last) => {
    await stopped("already pushed\n\n#12 body");
    await recover(how, how === "skip" ? undefined : { contents: "resolved" });
    expect(await loadOperation(git())).toBeNull();
    expect(message()).toBe(`already pushed\n\n#12 body\n\nthree${last}`);
    expect(message("HEAD^")).toBe("init");
  });

  it("keeps letters that name no encoding in the message they are added to", async () => {
    const [header] = read(["cat-file", "commit", "HEAD"]).split("\n\n");
    const latin = Buffer.concat([
      Buffer.from(`${header}\n\n`),
      Buffer.from("Gr\u00f6\u00dfe", "latin1")
    ]);
    const store = ["hash-object", "-t", "commit", "-w", "--stdin"];
    const id = execFileSync("git", store, { cwd: repo(), input: latin }).toString().trim();
    read(["reset", "-q", "--hard", id]);
    commit("f", "one");
    commit("f", "two");
    commit("h", "three", "Maß");
    await expect(
      interactive(id, ([one, two, three]) => [
        { ...one!, action: "drop" },
        two!,
        { ...three!, action: "squash" }
      ])
    ).rejects.toThrow();
    await recover("skip");
    expect(message()).toBe("Größe\n\nMaß");
  });
});

it("keeps the message of a Squash that was folded by hand before the stop is skipped", async () => {
  const base = head();
  commit("f", "first");
  commit("f", "unwanted");
  commit("f", "conflicts");
  await expect(
    interactive(base, ([first, unwanted, conflicts]) => [
      first!,
      { ...unwanted!, action: "drop" },
      { ...conflicts!, action: "squash" }
    ])
  ).rejects.toThrow();
  write("f", "resolved");
  read(["commit", "-a", "--amend", "--no-edit"]);
  await recover("skip");
  expect(messages(`${base}..`)).toEqual(["first\n\nconflicts"]);
  expect(read(["show", "HEAD:f"])).toBe("resolved");
});

describe("the message of a Pick", () => {
  const raw = (revision: string) =>
    execFileSync("git", ["cat-file", "commit", revision], { cwd: repo() })
      .toString()
      .split(/\n\n(.*)/s)[1];

  it("stays exactly as it is when Fixups fold into it", async () => {
    const base = head();
    const text = "#1 a\n\nhard break  \n\n\n\n# not a comment";
    commit("a", "a", text);
    commit("b", "b", "fixup! #1 a");
    await interactive(base, ([a, b]) => [a!, { ...b!, action: "fixup" }]);
    expect(read(["rev-list", "--count", `${base}..`])).toBe("1");
    expect(raw("HEAD")).toBe(`${text}\n`);
  });

  it("holds nothing else when one of its Fixups is skipped and the next one conflicts", async () => {
    // Older Git, 2.39 for one, writes the header of the commit into its message here.
    const base = head();
    commit("a", "a");
    commit("b", "b");
    commit("f", "unwanted");
    commit("f", "one");
    commit("f", "two");
    await expect(
      interactive(base, ([a, b, unwanted, one, two]) => [
        a!,
        { ...b!, action: "fixup" },
        { ...unwanted!, action: "drop" },
        { ...one!, action: "fixup" },
        { ...two!, action: "fixup" }
      ])
    ).rejects.toThrow();
    await expect(recover("skip")).rejects.toThrow();
    await recover("continue", { contents: "resolved" });
    expect(messages(`${base}..`)).toEqual(["a"]);
  });

  it("is the commit's own, whatever was typed before it went back from Reword to Pick", async () => {
    const base = head();
    commit("a", "a", "#1 a");
    commit("b", "b");
    commit("c", "c");
    await interactive(base, ([a, b, c]) => [
      { ...a!, message: "#2 given up" },
      { ...b!, action: "fixup" },
      { ...c!, message: "#3 given up" }
    ]);
    expect(subjects(`${base}..`)).toBe("c\n#1 a");
  });
});

describe("a reworded message", () => {
  it("is set on a commit that changes nothing", async () => {
    const base = head();
    read(["commit", "--allow-empty", "-m", "trigger CI"]);
    commit("a", "a");
    await interactive(base, ([empty, a]) => [
      { ...empty!, action: "reword", message: "Trigger CI again" },
      a!
    ]);
    expect(subjects(`${base}..`)).toBe("a\nTrigger CI again");
  });

  it("is kept in full on a commit that stops for a conflict", async () => {
    const base = head();
    commit("f", "one");
    commit("f", "two");
    await expect(
      interactive(base, ([one, two]) => [
        { ...one!, action: "drop" },
        { ...two!, action: "reword", message: "\n two  \n\n\n\nbody\n\n" }
      ])
    ).rejects.toThrow();
    await recover("continue", { contents: "two" });
    expect(read(["cat-file", "commit", "HEAD"]).split(/\n\n(.*)/s)[1]).toBe(" two\n\nbody");
  });
});

describe("the messages typed for a rebase", () => {
  /** A rebase with a typed message that stops before the commit it is for. */
  async function stopped() {
    const base = head();
    commit("f", "one");
    commit("f", "two", "two");
    await expect(
      interactive(base, ([one, two]) => [
        { ...one!, action: "drop" },
        { ...two!, action: "reword", message: "typed" }
      ])
    ).rejects.toThrow();
    return base;
  }

  /** Abort that rebase in a terminal and begin another one there, which stops at the same commit. */
  function begunAgain(base: string) {
    const two = read(["rev-parse", "main"]);
    read(["rebase", "--abort"]);
    expect(fs.existsSync(helpers())).toBe(true);
    const todo = path.join(repo(), ".git", "todo");
    fs.writeFileSync(todo, `reword ${two}\n`);
    expect(() =>
      read(["rebase", "-i", base], {
        GIT_SEQUENCE_EDITOR: `cp '${todo.replaceAll("\\", "/")}'`,
        GIT_EDITOR: "true"
      })
    ).toThrow();
  }

  it("are not used in another one, begun in a terminal after that was aborted there", async () => {
    const base = await stopped();
    begunAgain(base);
    await recover("continue", { contents: "two" });
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual(["two"]);
    expect(fs.existsSync(helpers())).toBe(false);
  });

  it.each(["continue", "skip", "abort"] as const)(
    "do not keep another one from its %s when a full disk cut them off",
    async (resolution) => {
      const base = await stopped();
      begunAgain(base);
      fs.truncateSync(path.join(helpers(), "plan.json"));
      await recover(resolution, { contents: "two" });
      expect(await loadOperation(git())).toBeNull();
      expect(messages(`${base}..`)).toEqual(
        { continue: ["two"], skip: [], abort: ["two", "one"] }[resolution]
      );
      expect(fs.existsSync(helpers())).toBe(false);
    }
  );

  it("are not left out without a word when they are damaged, and the rebase can be aborted", async () => {
    const base = await stopped();
    fs.truncateSync(path.join(helpers(), "plan.json"));
    await expect(recover("continue", { contents: "two" })).rejects.toThrow();
    await recover("abort");
    expect(await loadOperation(git())).toBeNull();
    expect(messages(`${base}..`)).toEqual(["two", "one"]);
  });

  it("go with what refused them, before a later edit of a message fails for another reason", async () => {
    const base = head();
    const target = commit("a", "a");
    commit("b", "b");
    hook("prepare-commit-msg", "echo refused >&2; exit 1");
    await expect(
      interactive(base, ([a, b]) => [{ ...a!, action: "reword", message: "#1" }, b!])
    ).rejects.toThrow(/refused/);
    read(["rebase", "--abort"]);
    fs.rmSync(path.join(repo(), ".git", "hooks", "prepare-commit-msg"));
    signing("grep -q '^b' && exit 1");
    const plan = await loadRewordPlan(git(), target);
    const failed = run({ kind: "reword", plan, message: "edited" });
    // Git says that gpg failed in the language it is set to.
    await expect(failed).rejects.toThrow(/^(?![^]*refused)[^]*gpg/);
    expect(messages(`${base}..`)).toEqual(["b", "a"]);
  });

  it("are used in one that an earlier version of Branchwise began", async () => {
    const base = await stopped();
    const file = path.join(helpers(), "plan.json");
    const { marks, ...plan } = JSON.parse(fs.readFileSync(file, "utf8"));
    expect(marks).toBe(true);
    fs.writeFileSync(file, JSON.stringify(plan));
    fs.rmSync(path.join(repo(), ".git", "rebase-merge", "branchwise-plan"));
    await recover("continue", { contents: "two" });
    expect(messages(`${base}..`)).toEqual(["typed"]);
  });

  it.each(["continue", "skip"] as const)(
    "do not matter to a %s in a rebase that a version before 0.20 began",
    async (resolution) => {
      const base = head();
      commit("g", "g");
      commit("f", "one");
      commit("f", "two");
      await expect(
        interactive(base, ([g, one, two]) => [
          g!,
          { ...one!, action: "drop" },
          { ...two!, action: "squash" }
        ])
      ).rejects.toThrow();
      const state = path.join(repo(), ".git", "rebase-merge");
      const file = path.join(helpers(), "plan.json");
      const { marks, amend, others, hooks, ...plan } = JSON.parse(fs.readFileSync(file, "utf8"));
      expect([marks, hooks]).toEqual([true, false]);
      expect(Object.keys(amend)).toEqual(Object.keys(others));
      fs.writeFileSync(file, JSON.stringify(plan));
      fs.rmSync(path.join(state, "branchwise-plan"));
      const todo = path.join(state, "git-rebase-todo");
      fs.writeFileSync(todo, fs.readFileSync(todo, "utf8").replace(/^exec .*\n/gm, ""));
      await recover(resolution, { contents: "two" });
      expect(await loadOperation(git())).toBeNull();
      expect(subjects(`${base}..`)).toBe("g");
    }
  );
});

it("keeps typed text readable when commits are stored in another encoding", async () => {
  read(["config", "user.name", "Jürgen Müller"]);
  const base = head();
  commit("a", "a");
  commit("b", "b", "Übersicht");
  commit("c", "c");
  commit("d", "d", "Maß");
  read(["config", "i18n.commitEncoding", "ISO-8859-1"]);
  await interactive(base, ([a, b, c, d]) => [
    { ...a!, action: "reword", message: "Größe" },
    b!,
    { ...c!, squashMessage: "Höhe, 高さ" },
    { ...d!, action: "squash" }
  ]);
  const log = read(["-c", "i18n.logOutputEncoding=UTF-8", "log", "--format=%an: %s", `${base}..`]);
  expect(log).toBe(
    ["Höhe, 高さ", "Übersicht", "Größe"].map((text) => `Jürgen Müller: ${text}`).join("\n")
  );
});
