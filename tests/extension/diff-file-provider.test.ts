import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { afterAll, describe, expect, test, vi } from "vitest";
import type { Uri } from "vscode";

import { createGit } from "@/backend/gitClient";
import { IMAGE_SIZE_LIMIT, loadImageSide } from "@/extension/image-diff";
import { encodeDiffBlobUri, encodeDiffDocUri } from "@/old-extension/diffDocProvider";
import { asFileUri, DiffFileProvider } from "@/old-extension/diffFileProvider";

import { git, gitOutput, makeRepo } from "@tests/backend/helpers";

vi.mock("vscode", () => {
  const failure = (code: string) => (uri: { path: string }) =>
    Object.assign(new Error(`${code}: ${uri.path}`), { code });
  return {
    Uri: { from: (parts: object) => ({ ...parts }) },
    FileType: { File: 1 },
    FileSystemError: {
      FileNotFound: failure("FileNotFound"),
      NoPermissions: failure("NoPermissions")
    },
    EventEmitter: vi.fn(),
    l10n: { t: (message: string) => message }
  };
});

const repo = makeRepo();
const other = makeRepo();
afterAll(() => {
  for (const folder of [repo, other]) {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 0xff, 0x0a]);

function commit(files: Record<string, Buffer | string | null>) {
  for (const [name, content] of Object.entries(files)) {
    const file = path.join(repo, name);
    if (content === null) {
      fs.rmSync(file);
    } else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, content);
    }
  }
  git(["add", "-A"], repo);
  git(["commit", "-q", "-m", "files"], repo);
  return gitOutput(["rev-parse", "HEAD"], repo);
}

/** A picture kept in Git LFS: the pointer Git stores, and where its contents would be. */
function inLfs(contents: Buffer, storage = path.join(repo, ".git", "lfs")) {
  const oid = createHash("sha256").update(contents).digest("hex");
  const folder = path.join(storage, "objects", oid.slice(0, 2), oid.slice(2, 4));
  return {
    pointer: `version https://git-lfs.github.com/spec/v1\noid sha256:${oid}\nsize ${contents.length}\n`,
    /** As Git LFS does when the picture is added here, or checked out. */
    download(written = contents) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(path.join(folder, oid), written);
    }
  };
}

const client = () => createGit(repo, "git");
const provider = (saved: (folder: string) => boolean = () => false) =>
  new DiffFileProvider((folder) => createGit(folder, "git"), saved);

describe("files of previews", () => {
  test("hold the bytes Git stored, at a commit, its parent, and as an object", async () => {
    // Windows allows no question mark in a name.
    const name = process.platform === "win32" ? "dir/pic #%.png" : "dir/pic #?%.png";
    const first = commit({ [name]: PNG });
    const later = Buffer.concat([PNG, PNG]);
    const second = commit({ [name]: later });
    const files = provider();
    const read = async (document: Uri) => {
      const uri = asFileUri(document);
      expect(uri.path).toBe(`/${name}`);
      const contents = Buffer.from(await files.readFile(uri));
      expect(await files.stat(uri)).toEqual({ type: 1, ctime: 0, mtime: 0, size: contents.length });
      return contents;
    };
    expect(await read(encodeDiffDocUri(repo, name, first))).toEqual(PNG);
    expect(await read(encodeDiffDocUri(repo, name, `${second}^`))).toEqual(PNG);
    expect(await read(encodeDiffDocUri(repo, name, second))).toEqual(later);
    const blob = gitOutput(["rev-parse", `${first}:${name}`], repo);
    expect(await read(encodeDiffBlobUri(repo, name, blob))).toEqual(PNG);
  });

  test("have the size of the file, also of one too large to be a pointer", async () => {
    const id = commit({ "large.png": Buffer.alloc(5000, 7) });
    const uri = asFileUri(encodeDiffDocUri(repo, "large.png", id));
    expect((await provider().stat(uri)).size).toBe(5000);
  });

  test("are not found where Git has none, nor in a repository the extension does not know", async () => {
    const id = commit({ "there.png": PNG });
    const missing = [
      encodeDiffDocUri(repo, "gone.png", id),
      encodeDiffDocUri(repo, "there.png", "HEAD"),
      encodeDiffDocUri(repo, "there.png", "0".repeat(40)),
      encodeDiffBlobUri(repo, "there.png", null),
      // Nothing in this process built a URI for this repository.
      {
        path: "there.png",
        query: `commit=${id}&repo=${encodeURIComponent(other)}`
      } as unknown as Uri
    ].map(asFileUri);
    const files = provider();
    await Promise.all(
      missing.flatMap((uri) => [
        expect(files.readFile(uri)).rejects.toMatchObject({ code: "FileNotFound" }),
        expect(files.stat(uri)).rejects.toMatchObject({ code: "FileNotFound" })
      ])
    );
  });

  test("open again after a restart in a repository with saved state", async () => {
    const id = gitOutput(["rev-parse", "HEAD"], other);
    const uri = asFileUri({
      path: "f",
      query: `commit=${id}&repo=${encodeURIComponent(other)}`
    } as unknown as Uri);
    expect(Buffer.from(await provider(() => true).readFile(uri)).toString()).toBe("x");
  });

  test("cannot be changed", () => {
    const files = provider();
    const uri = asFileUri(encodeDiffDocUri(repo, "there.png", "a".repeat(40)));
    for (const change of ["writeFile", "delete", "rename", "createDirectory"] as const) {
      expect(() => files[change](uri)).toThrow("NoPermissions");
    }
  });

  test("hold the contents of a picture in Git LFS once they are on this computer", async () => {
    const contents = Buffer.alloc(3000, 5);
    const { pointer, download } = inLfs(contents);
    const uri = asFileUri(encodeDiffDocUri(repo, "lfs.png", commit({ "lfs.png": pointer })));
    const files = provider();
    expect(Buffer.from(await files.readFile(uri)).toString()).toBe(pointer);
    expect((await files.stat(uri)).size).toBe(pointer.length);

    download();
    expect(Buffer.from(await files.readFile(uri))).toEqual(contents);
    expect((await files.stat(uri)).size).toBe(3000);
  });
});

describe("a picture kept in Git LFS, in the comparison of a commit", () => {
  test("shows what was downloaded, and otherwise its size and that it was not", async () => {
    // The pointer is about 130 bytes of text, which no browser can show as a picture.
    const contents = Buffer.concat([PNG, Buffer.alloc(2000, 1)]);
    const { pointer, download } = inLfs(contents);
    const id = commit({ "panel.png": pointer });
    const load = () => loadImageSide(client(), id, "panel.png");
    expect(await load()).toEqual({ state: "notDownloaded", size: contents.length });

    // A download that stopped halfway is not the picture.
    download(contents.subarray(0, 100));
    expect(await load()).toEqual({ state: "notDownloaded", size: contents.length });

    download();
    expect(await load()).toEqual({
      state: "image",
      size: contents.length,
      type: "image/png",
      bytes: contents
    });
  });

  test("is found from a linked worktree, and in the folder the settings name", async () => {
    const contents = Buffer.concat([PNG, Buffer.alloc(300, 2)]);
    const { pointer, download } = inLfs(contents, path.join(repo, ".git", "elsewhere"));
    const id = commit({ "moved.png": pointer });
    download();
    git(["config", "lfs.storage", "elsewhere"], repo);
    const worktree = path.join(repo, ".git", "a worktree");
    git(["worktree", "add", "-q", "--detach", worktree, id], repo);
    try {
      expect(await loadImageSide(client(), id, "moved.png")).toMatchObject({ bytes: contents });
      expect(await loadImageSide(createGit(worktree, "git"), id, "moved.png")).toMatchObject({
        bytes: contents
      });
    } finally {
      git(["config", "--unset", "lfs.storage"], repo);
    }
  });

  test("is too large by the size of its contents, not of the pointer", async () => {
    const pointer = `version https://git-lfs.github.com/spec/v1\noid sha256:${"a".repeat(64)}\nsize ${IMAGE_SIZE_LIMIT + 1}\n`;
    const id = commit({ "huge.png": pointer });
    expect(await loadImageSide(client(), id, "huge.png")).toEqual({
      state: "tooLarge",
      size: IMAGE_SIZE_LIMIT + 1
    });
  });

  test("does not mistake a file that only starts like a pointer for one", async () => {
    const text = "version https://git-lfs.github.com/spec/v1\nThis explains pointers.\n";
    const id = commit({ "odd.svg": text });
    expect(await loadImageSide(client(), id, "odd.svg")).toMatchObject({
      state: "image",
      size: text.length
    });
  });
});
