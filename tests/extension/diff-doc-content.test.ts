import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { createGit } from "@/backend/gitClient";
import { normalizeRepoPath } from "@/backend/utils/repoPath";
import {
  DiffDocProvider,
  encodeDiffBlobUri,
  encodeDiffDocUri
} from "@/old-extension/diffDocProvider";

import { makeRepo } from "@tests/backend/helpers";

/**
 * A file name that needs escaping in a URI. Git for Windows refuses `?` and control characters in
 * index paths, since NTFS cannot store them, so Windows gets other awkward characters.
 */
const ODD_NAME = process.platform === "win32" ? "odd #%&[] {x}.txt" : "odd #?\tname.txt";

/** The files VS Code was asked to decode content for, as it would read each of them. */
const decoded = vi.hoisted(() => [] as string[]);

vi.mock("vscode", () => ({
  Uri: {
    from: (parts: { scheme: string; path: string; query: string }) => ({
      ...parts,
      toString: () => `${parts.scheme}:${encodeURIComponent(parts.path)}?${parts.query}`
    }),
    file: (fsPath: string) => ({ scheme: "file", fsPath })
  },
  EventEmitter: class {
    event = () => ({ dispose() {} });
    dispose() {}
  },
  l10n: {
    t: (message: string, ...values: unknown[]) =>
      values.reduce<string>(
        (sentence, value, index) => sentence.replace(`{${index}}`, String(value)),
        message
      )
  },
  workspace: {
    onDidCloseTextDocument: () => ({ dispose() {} }),
    // As VS Code decodes: by the encoding its settings give the file, here ISO-8859-1 for
    // `latin1.txt` and UTF-8 for the rest, and with a refusal of content that is not text. The
    // zero bytes of UTF-16, which it recognises, do not make a file binary.
    decode: async (content: Uint8Array, options: { uri: { fsPath: string } }) => {
      decoded.push(options.uri.fsPath);
      if (options.uri.fsPath.endsWith("utf16.txt")) {
        return Buffer.from(content).toString("utf16le");
      }
      if (content.includes(0)) {
        throw new Error("The content is binary");
      }
      const latin = options.uri.fsPath.endsWith("latin1.txt");
      return Buffer.from(content).toString(latin ? "latin1" : "utf8");
    }
  }
}));

/** Run Git in `cwd`, feeding it `input`, and return what it printed without the final newline. */
function run(cwd: string, args: string[], input?: string | Buffer) {
  return execFileSync("git", args, { cwd, input, stdio: ["pipe", "pipe", "pipe"] })
    .toString()
    .replace(/\n$/, "");
}

/**
 * Commit entries straight into the index, bypassing the working tree and every filter, so the
 * stored bytes are exactly the ones given whatever the platform. A `{ link }` entry is a symbolic
 * link and a `{ gitlink }` entry a submodule commit.
 */
function commitEntries(
  repo: string,
  message: string,
  entries: Record<string, string | Buffer | { link: string } | { gitlink: string }>
) {
  for (const [name, entry] of Object.entries(entries)) {
    let mode = "100644";
    let object: string;
    if (typeof entry === "object" && "gitlink" in entry) {
      mode = "160000";
      object = entry.gitlink;
    } else {
      const bytes = typeof entry === "object" && "link" in entry ? entry.link : entry;
      mode = typeof entry === "object" && "link" in entry ? "120000" : mode;
      object = run(repo, ["hash-object", "-w", "--no-filters", "--stdin"], bytes);
    }
    run(repo, ["update-index", "--add", "--cacheinfo", `${mode},${object},${name}`]);
  }
  run(repo, ["commit", "-q", "-m", message]);
  return run(repo, ["rev-parse", "HEAD"]);
}

const temporary: string[] = [];
let repo: string;
let root: string;
let second: string;
let third: string;
let merge: string;

beforeAll(() => {
  repo = makeRepo();
  temporary.push(repo);
  root = run(repo, ["rev-parse", "HEAD"]);
  run(repo, ["tag", "-a", "v1", "-m", "first release", root]);
  second = commitEntries(repo, "second", {
    ".gitattributes": "conv.txt diff=shout filter=shout\nx.eol text eol=crlf\n",
    "dir/a.txt": "A\n",
    "dir/b.txt": "B",
    "crlf.txt": "l1\r\nl2\r\n",
    "bom.txt": "﻿bom",
    "latin1.txt": Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]),
    "bin.dat": Buffer.from([0x00, 0x01, 0x02, 0xff, 0x0a]),
    "utf16.txt": Buffer.from("wide é\n", "utf16le"),
    "empty.txt": "",
    "conv.txt": "raw text\n",
    "x.eol": "e1\ne2\n",
    [ODD_NAME]: "odd",
    link: { link: "dir/a.txt" }
  });
  // Both drivers would shout; `git show` must use neither.
  run(repo, ["config", "diff.shout.textconv", "tr a-z A-Z <"]);
  run(repo, ["config", "filter.shout.smudge", "tr a-z A-Z"]);
  third = commitEntries(repo, "submodule", {
    sm: { gitlink: "9d".repeat(20) },
    // A submodule whose commit this repository has as well, as one on a branch of its own does.
    "pages/own": { gitlink: root },
    "bin.dat": Buffer.from([0x00, 0x01, 0x03, 0xff, 0x0a])
  });
  // A merge whose second parent changed `f`, so its first parent is told apart.
  const side = run(repo, [
    "commit-tree",
    "-p",
    root,
    "-m",
    "side",
    run(repo, ["mktree"], `100644 blob ${run(repo, ["hash-object", "-w", "--stdin"], "side")}\tf\n`)
  ]);
  merge = run(repo, ["commit-tree", "-p", third, "-p", side, "-m", "merge", `${third}^{tree}`]);
});

afterAll(() => {
  for (const folder of temporary) {
    fs.rmSync(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

/** A provider over real Git that records each folder it makes a client for. */
function realGit(saved: (key: string) => boolean = () => false) {
  const folders: string[] = [];
  const provider = new DiffDocProvider((folder) => {
    folders.push(folder);
    return createGit(folder, "git");
  }, saved);
  return { provider, folders };
}

async function fileAt(file: string, commit: string) {
  return realGit().provider.provideTextDocumentContent(encodeDiffDocUri(repo, file, commit));
}

async function objectText(id: string) {
  return realGit().provider.provideTextDocumentContent(encodeDiffBlobUri(repo, "shown.txt", id));
}

describe("files at a commit", () => {
  test.each([
    ["crlf.txt", "l1\r\nl2\r\n"],
    ["bom.txt", "﻿bom"],
    // Read as VS Code reads the file itself, where UTF-8 would put a replacement character.
    ["latin1.txt", "café\n"],
    ["utf16.txt", "wide é\n"],
    ["empty.txt", ""],
    ["conv.txt", "raw text\n"],
    ["x.eol", "e1\ne2\n"],
    [ODD_NAME, "odd"],
    ["link", "dir/a.txt"],
    ["dir/b.txt", "B"]
  ])("shows %j exactly as stored", async (file, text) => {
    expect(await fileAt(file, second)).toBe(text);
  });

  test("names a binary file by its size and Git object, which differ with its content", async () => {
    // Raw bytes as text are unreadable, and tens of megabytes of them hold VS Code up for long.
    const line = (commit: string) =>
      `Binary file, 5 bytes, Git object ${run(repo, ["rev-parse", `${commit}:bin.dat`])}\n`;
    expect(await fileAt("bin.dat", second)).toBe(line(second));
    expect(await fileAt("bin.dat", third)).toBe(line(third));
    expect(line(second)).not.toBe(line(third));
  });

  test("names the commit of a submodule, as Git's own diffs do", async () => {
    expect(await fileAt("sm", third)).toBe(`Subproject commit ${"9d".repeat(20)}\n`);
    expect(await fileAt("sm", merge + "^")).toBe(`Subproject commit ${"9d".repeat(20)}\n`);
    expect(await fileAt("pages/own", third)).toBe(`Subproject commit ${root}\n`);
    // It is not in the commit before.
    expect(await fileAt("sm", second)).toBe("");
  });

  test("is decoded as VS Code decodes the work tree's file of that name", async () => {
    // A diff sets the version at a commit beside the file on disk. Read in another encoding
    // than VS Code reads that file in, every line with a letter outside ASCII would differ.
    decoded.length = 0;
    await fileAt("latin1.txt", second);
    await fileAt("dir/b.txt", second);
    expect(decoded.map((file) => normalizeRepoPath(file))).toEqual([
      normalizeRepoPath(path.join(repo, "latin1.txt")),
      normalizeRepoPath(path.join(repo, "dir", "b.txt"))
    ]);
  });

  test("shows the first parent's version, which a merge takes from its first parent", async () => {
    expect(await fileAt("f", second + "^")).toBe("x");
    expect(await fileAt("f", merge + "^")).toBe("x");
    expect(await fileAt("f", `${merge}^2`)).toBe("");
  });

  test.each([
    ["the parent of a root commit", "f", () => root + "^"],
    ["a file the commit lacks", "nope.txt", () => second],
    ["an absolute path", "/f", () => second],
    ["a path through ..", "dir/../f", () => second],
    ["a file inside a submodule", "sm/f", () => third]
  ])("shows an empty document for %s", async (_name, file, commit) => {
    expect(await fileAt(file, commit())).toBe("");
  });

  // Git takes a revision it cannot resolve for a path when a file of that name exists, and then
  // shows HEAD. Windows cannot name a file with `:`; there `dir/../f` above reaches `f` instead.
  test.skipIf(process.platform === "win32")(
    "shows an empty document when the revision also names a file in the working tree",
    async () => {
      const decoy = path.join(repo, `${second}:nope.txt`);
      fs.writeFileSync(decoy, "decoy");
      try {
        expect(await fileAt("nope.txt", second)).toBe("");
      } finally {
        fs.rmSync(decoy);
      }
    }
  );

  test("resolves ./ from the repository root, and lists a folder", async () => {
    expect(await fileAt("./f", second)).toBe("x");
    expect(await fileAt("dir", second)).toBe(`tree ${second}:dir\n\na.txt\nb.txt\n`);
  });

  test("refuses an empty path instead of listing the whole tree", async () => {
    const { provider, folders } = realGit();
    expect(provider.provideTextDocumentContent(encodeDiffDocUri(repo, "", second))).toBe("");
    expect(folders).toEqual([]);
  });

  test("reads through a tree or an annotated tag, but not through a blob", async () => {
    expect(await fileAt("f", run(repo, ["rev-parse", `${second}^{tree}`]))).toBe("x");
    expect(await fileAt("f", run(repo, ["rev-parse", "v1"]))).toBe("x");
    expect(await fileAt("f", run(repo, ["rev-parse", `${second}:f`]))).toBe("");
  });

  test("lets Git reject an ID of the wrong length for the repository", async () => {
    const { provider, folders } = realGit();
    const uri = encodeDiffDocUri(repo, "f", "e".repeat(64));
    expect(await provider.provideTextDocumentContent(uri)).toBe("");
    expect(folders).toEqual([repo]);
  });
});

describe("objects by ID", () => {
  test("shows a blob's bytes", async () => {
    expect(await objectText(run(repo, ["rev-parse", `${second}:dir/a.txt`]))).toBe("A\n");
  });

  test("shows Git's rendering of other objects", async () => {
    const tree = run(repo, ["rev-parse", `${second}^{tree}`]);
    expect(await objectText(tree)).toMatch(new RegExp(`^tree ${tree}\n\n\\.gitattributes\n`));
    expect(await objectText(root)).toContain("diff --git a/f b/f");
  });
});

/** A document of the test repository, or of `folder`, and what it holds. */
type Expected = [uri: import("vscode").Uri, text: string];

describe("many documents at once", () => {
  // VS Code asks for both sides of every file of a multi-file diff in one go. One process for
  // each took seconds in which no extension could run, and those that could not start came
  // out as empty documents.

  /** A stand-in Git that writes down the command of every process. */
  function countingGit() {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "branchwise-count-"));
    temporary.push(folder);
    const log = path.join(folder, "calls.log");
    const binary = path.join(folder, "git");
    fs.writeFileSync(binary, `#!/bin/sh\necho "$*" >> '${log}'\nexec git "$@"\n`, { mode: 0o755 });
    const commands = () =>
      (fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : []).map(
        (line) => /cat-file|show|ls-tree|config|rev-parse/.exec(line.replace(/ -c \S+/g, ""))?.[0]
      );
    return { binary, commands };
  }

  async function answers(expected: Expected[], binary = "git") {
    const provider = new DiffDocProvider(
      (folder) => createGit(folder, binary),
      () => false
    );
    const texts = await Promise.all(
      expected.map(([uri]) => provider.provideTextDocumentContent(uri))
    );
    provider.dispose();
    return texts;
  }

  function manyFiles(count: number): Expected[] {
    const names = Array.from({ length: count }, (_, index) => `many/${index}.txt`);
    const commit = commitEntries(
      repo,
      "many files",
      Object.fromEntries(names.map((name) => [name, `text of ${name}\n`]))
    );
    return names.flatMap((name): Expected[] => [
      [encodeDiffDocUri(repo, name, `${commit}^`), ""],
      [encodeDiffDocUri(repo, name, commit), `text of ${name}\n`]
    ]);
  }

  test.skipIf(process.platform === "win32")("start a few processes for all of them", async () => {
    const expected = manyFiles(40);
    const { binary, commands } = countingGit();
    expect(await answers(expected, binary)).toEqual(expected.map(([, text]) => text));
    // One asks whether the clone is a partial one, one reads, and one tells the files missing
    // on one side from submodules.
    expect(commands()).toEqual(["config", "cat-file", "ls-tree"]);
  });

  test("answer each as they do alone, whatever else is asked for", async () => {
    const newline = process.platform === "win32" ? "no newline" : "a\nname\r";
    const commit = commitEntries(repo, "a newline in a name", { [newline]: "found" });
    const expected: Expected[] = [
      [encodeDiffDocUri(repo, "dir/a.txt", second), "A\n"],
      [encodeDiffDocUri(repo, "dir", second), `tree ${second}:dir\n\na.txt\nb.txt\n`],
      [encodeDiffDocUri(repo, "nope.txt", second), ""],
      [encodeDiffDocUri(repo, "dir/../f", third), ""],
      [encodeDiffDocUri(repo, "sm", third), `Subproject commit ${"9d".repeat(20)}\n`],
      [encodeDiffDocUri(repo, newline, commit), "found"],
      [encodeDiffDocUri(repo, "pages/own", third), `Subproject commit ${root}\n`],
      [encodeDiffDocUri(repo, "empty.txt", second), ""],
      [encodeDiffDocUri(repo, "f", "e".repeat(40)), ""],
      [encodeDiffBlobUri(repo, "x", run(repo, ["rev-parse", `${second}:dir/b.txt`])), "B"],
      [encodeDiffBlobUri(repo, "x", "e".repeat(40)), ""],
      [encodeDiffDocUri(repo, "latin1.txt", second), "café\n"]
    ];
    expect(await answers(expected)).toEqual(expected.map(([, text]) => text));
  });

  test("lose none to an object that cannot be read", async () => {
    const damaged = makeRepo();
    temporary.push(damaged);
    const commit = commitEntries(damaged, "files", { one: "1", two: "2", three: "3" });
    const blob = run(damaged, ["rev-parse", `${commit}:two`]);
    const object = path.join(damaged, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    fs.chmodSync(object, 0o644);
    fs.writeFileSync(object, "not an object");
    const texts = await answers(
      ["one", "two", "three"].map((name) => [encodeDiffDocUri(damaged, name, commit), ""])
    );
    expect(texts).toEqual(["1", "", "3"]);
  });

  test.skipIf(process.platform === "win32")(
    "are read one by one in a partial clone, which downloads what it lacks",
    async () => {
      const partial = makeRepo();
      temporary.push(partial);
      const commit = commitEntries(partial, "files", { one: "1", two: "2", three: "3" });
      run(partial, ["config", "remote.origin.promisor", "true"]);
      run(partial, ["config", "remote.origin.partialclonefilter", "blob:none"]);
      const { binary, commands } = countingGit();
      const texts = await answers(
        ["one", "two", "three"].map((name) => [encodeDiffDocUri(partial, name, commit), ""]),
        binary
      );
      expect(texts).toEqual(["1", "2", "3"]);
      expect(commands()).toEqual(["config", "show", "show", "show"]);
    }
  );

  test("name a submodule's commit wherever this repository has it as well", async () => {
    const own = makeRepo();
    temporary.push(own);
    const pages = run(own, ["rev-parse", "HEAD"]);
    // A file that holds what Git shows for a commit is still a file, and the user's settings
    // for how it shows one make no difference.
    const log = `commit ${pages}\n`;
    run(own, ["config", "format.pretty", "oneline"]);
    run(own, ["config", "log.abbrevCommit", "true"]);
    run(own, ["config", "color.ui", "always"]);
    const cut = Array.from({ length: 5000 }, (_, index) => index).join();
    const commit = commitEntries(own, "submodule", { pages: { gitlink: pages }, log, cut });
    const wanted: Expected[] = [
      [encodeDiffDocUri(own, "pages", commit), `Subproject commit ${pages}\n`],
      [encodeDiffDocUri(own, "log", commit), log]
    ];
    expect(await answers(wanted)).toEqual(wanted.map(([, text]) => text));

    // One object that cannot be read has each of the others read by itself.
    const blob = run(own, ["rev-parse", `${commit}:cut`]);
    const object = path.join(own, ".git", "objects", blob.slice(0, 2), blob.slice(2));
    fs.chmodSync(object, 0o644);
    fs.truncateSync(object, 2000);
    const all: Expected[] = [...wanted, [encodeDiffDocUri(own, "cut", commit), ""]];
    expect(await answers(all)).toEqual(all.map(([, text]) => text));

    // So does a partial clone.
    run(own, ["config", "remote.origin.promisor", "true"]);
    run(own, ["config", "remote.origin.partialclonefilter", "blob:none"]);
    expect(await answers(wanted)).toEqual(wanted.map(([, text]) => text));
  });

  test.skipIf(process.platform === "win32")(
    "do not wait in a partial clone for one whose download hangs, which is tried once",
    async () => {
      const origin = makeRepo();
      const clone = `${origin}-partial`;
      temporary.push(origin, clone);
      commitEntries(origin, "earlier", { "a.txt": "earlier" });
      fs.writeFileSync(path.join(origin, "a.txt"), "now");
      run(origin, ["add", "a.txt"]);
      run(origin, ["commit", "-q", "-m", "now"]);
      run(origin, ["config", "uploadpack.allowFilter", "true"]);
      run(origin, ["clone", "-q", "--filter=blob:none", `file://${origin}`, clone]);
      const head = run(clone, ["rev-parse", "HEAD"]);
      // The server cannot be reached any more, and only says so once `down` is there.
      const attempts = path.join(clone, "attempts");
      const down = path.join(clone, "down");
      const ssh = path.join(clone, "ssh");
      fs.writeFileSync(
        ssh,
        `#!/bin/sh\necho x >> '${attempts}'\nuntil [ -e '${down}' ]; do sleep 0.05; done\nexit 1\n`,
        { mode: 0o755 }
      );
      run(clone, ["config", "core.sshCommand", ssh]);
      run(clone, ["config", "ssh.variant", "simple"]);
      run(clone, ["config", "remote.origin.url", "ssh://host.invalid/repository"]);
      const tried = () => fs.readFileSync(attempts, "utf8").length / 2;

      const { provider } = realGit();
      const lacking = provider.provideTextDocumentContent(
        encodeDiffDocUri(clone, "a.txt", `${head}^`)
      );
      try {
        await vi.waitFor(() => expect(tried()).toBe(1), { timeout: 10_000 });
        // The checkout brought this version, so nothing has to be downloaded for it.
        const here = provider.provideTextDocumentContent(encodeDiffDocUri(clone, "a.txt", head));
        const late = new Promise((resolve) => setTimeout(resolve, 5000, "still waiting"));
        expect(await Promise.race([here, late])).toBe("now");
      } finally {
        fs.writeFileSync(down, "");
      }
      expect(await lacking).toBe("");

      // Git may try more than once to read one file. Telling whether a submodule is there
      // instead must not try again.
      const times = tried();
      expect(() => run(clone, ["show", `${head}^:a.txt`])).toThrow();
      expect(tried()).toBe(2 * times);
    }
  );
});

describe("where Git runs", () => {
  test("serves a repository nothing was built for when it has saved state", async () => {
    const elsewhere = makeRepo();
    temporary.push(elsewhere);
    const head = run(elsewhere, ["rev-parse", "HEAD"]);
    const asked: string[] = [];
    const { provider, folders } = realGit((key) => {
      asked.push(key);
      return key === normalizeRepoPath(elsewhere);
    });
    const spelled = path.join(elsewhere, "gone", "..");
    const uri = {
      path: "f",
      query: `commit=${head}&repo=${encodeURIComponent(spelled)}`,
      toString: () => "saved elsewhere"
    } as unknown as import("vscode").Uri;
    fs.mkdirSync(path.join(elsewhere, "gone"));

    expect(await provider.provideTextDocumentContent(uri)).toBe("x");
    expect(asked).toEqual([normalizeRepoPath(elsewhere)]);
    // The client is made for the folder exactly as the URI spells it.
    expect(folders).toEqual([spelled]);
  });

  test("asks nothing about repositories it built URIs for", async () => {
    const saved = vi.fn(() => false);
    const { provider, folders } = realGit(saved);
    expect(await provider.provideTextDocumentContent(encodeDiffDocUri(repo, "f", root))).toBe("x");
    expect(saved).not.toHaveBeenCalled();
    expect(folders).toEqual([repo]);
  });

  test("shows an empty document when the folder or Git is missing", async () => {
    const missing = path.join(os.tmpdir(), `branchwise-missing-${process.pid}-${Date.now()}`);
    const { provider } = realGit();
    expect(provider.provideTextDocumentContent(encodeDiffDocUri(missing, "f", root))).toBe("");

    const noGit = new DiffDocProvider(
      (folder) => createGit(folder, path.join(missing, "git")),
      () => false
    );
    expect(await noGit.provideTextDocumentContent(encodeDiffDocUri(repo, "f", root))).toBe("");
  });

  test("shows an empty document for a folder that is not a repository", async () => {
    const plain = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "branchwise-plain-"))
    );
    temporary.push(plain);
    const { provider } = realGit();
    expect(await provider.provideTextDocumentContent(encodeDiffDocUri(plain, "f", root))).toBe("");
  });
});

const [major = 0, minor = 0] = run(os.tmpdir(), ["--version"])
  .replace(/^git version /, "")
  .split(".")
  .map(Number);

describe.skipIf(major < 2 || (major === 2 && minor < 29))("SHA-256 repositories", () => {
  test("serve files and blobs by their 64-character IDs, and nothing by 40", async () => {
    const sha256 = fs.realpathSync.native(
      fs.mkdtempSync(path.join(os.tmpdir(), "branchwise-256-"))
    );
    temporary.push(sha256);
    run(sha256, ["init", "-q", "--object-format=sha256"]);
    run(sha256, ["config", "user.name", "T"]);
    run(sha256, ["config", "user.email", "t@t.com"]);
    const head = commitEntries(sha256, "only", { f: "long ids" });
    const blob = run(sha256, ["rev-parse", "HEAD:f"]);
    expect(head).toHaveLength(64);

    const { provider } = realGit();
    expect(await provider.provideTextDocumentContent(encodeDiffDocUri(sha256, "f", head))).toBe(
      "long ids"
    );
    expect(await provider.provideTextDocumentContent(encodeDiffBlobUri(sha256, "f", blob))).toBe(
      "long ids"
    );
    expect(
      await provider.provideTextDocumentContent(encodeDiffDocUri(sha256, "f", "7".repeat(40)))
    ).toBe("");
  });
});
