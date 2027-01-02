import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import type { GitClient } from "@/backend/gitClient";

/** A file kept in Git LFS: the SHA-256 hash of its contents, and their size in bytes. */
export type LfsPointer = { oid: string; size: number };

/** The most bytes a pointer has. */
export const LFS_POINTER_LIMIT = 1024;

const POINTER =
  /^version https:\/\/git-lfs\.github\.com\/spec\/v1\noid sha256:([0-9a-f]{64})\nsize (\d+)\n?$/;

/** What `bytes` stand for when they are the text Git stores for a file kept in Git LFS. */
export function lfsPointer(bytes: Buffer): LfsPointer | null {
  if (bytes.length > LFS_POINTER_LIMIT) {
    return null;
  }
  const [, oid, size] = POINTER.exec(bytes.toString("latin1")) ?? [];
  return oid === undefined ? null : { oid, size: Number(size) };
}

/** The folder Git LFS keeps the repository's downloaded files in. */
async function storage(git: GitClient) {
  const [common, configured] = await Promise.all([
    git.raw(["rev-parse", "--path-format=absolute", "--git-common-dir"]),
    // Git exits with 1 when the setting is not there, which is usual.
    git.raw(["config", "--type=path", "--get", "lfs.storage"]).catch(() => "")
  ]);
  return path.resolve(common.replace(/\n$/, ""), configured.replace(/\n$/, "") || "lfs");
}

/**
 * The contents `pointer` stands for, or null when they are not on this computer. Nothing is
 * downloaded: looking at an old version must not depend on a server, or ask for a password.
 */
export async function readLfsFile(git: GitClient, pointer: LfsPointer): Promise<Buffer | null> {
  const { oid, size } = pointer;
  try {
    const file = path.join(await storage(git), "objects", oid.slice(0, 2), oid.slice(2, 4), oid);
    return (await stat(file)).size === size ? await readFile(file) : null;
  } catch {
    return null;
  }
}
