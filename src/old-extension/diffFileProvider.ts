import * as vscode from "vscode";

import { readRevisions, revisionSize } from "@/backend/queries/revisions";
import { LFS_POINTER_LIMIT, lfsPointer, readLfsFile } from "@/backend/utils/lfs";
import { requestOf } from "@/old-extension/diffDocProvider";
import type { ClientFor } from "@/old-extension/diffDocProvider";

/**
 * The file behind `document`, a `branchwise:` URI, for editors that need its bytes, such as VS
 * Code's image preview. The scheme is not `branchwise:` as well because VS Code would then read
 * text through the file, too, and not in the encoding `DiffDocProvider` finds for it. A URI of
 * files has to have a path from the root.
 */
export function asFileUri(document: vscode.Uri): vscode.Uri {
  return vscode.Uri.from({
    scheme: DiffFileProvider.scheme,
    path: `/${document.path}`,
    query: document.query
  });
}

/**
 * Serves `branchwise-file:` files from Git, read-only: the same versions of files as the
 * `branchwise:` documents, for the same repositories, but as stored. A file kept in Git LFS
 * reads as its contents when they have been downloaded.
 */
export class DiffFileProvider implements vscode.FileSystemProvider {
  static scheme = "branchwise-file";

  private readonly forRepo: ClientFor;
  private readonly isSavedRepo: (repo: string) => boolean;
  // Files never change, so this never fires; VS Code subscribes to it all the same.
  readonly onDidChangeFile: vscode.Event<vscode.FileChangeEvent[]> = () => ({ dispose() {} });

  /** The arguments are those of `DiffDocProvider`. */
  constructor(forRepo: ClientFor, isSavedRepo: (repo: string) => boolean) {
    this.forRepo = forRepo;
    this.isSavedRepo = isSavedRepo;
  }

  watch(): vscode.Disposable {
    return { dispose() {} };
  }

  async stat(uri: vscode.Uri): Promise<vscode.FileStat> {
    const { git, revision } = await this.open(uri);
    const stored = await revisionSize(git, revision);
    if (stored === null) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    // Something this small can be a pointer to a file kept in Git LFS, whose size counts then.
    const size = stored > LFS_POINTER_LIMIT ? stored : (await this.readFile(uri)).length;
    return { type: vscode.FileType.File, ctime: 0, mtime: 0, size };
  }

  async readFile(uri: vscode.Uri): Promise<Uint8Array> {
    const { git, repo, revision } = await this.open(uri);
    const [contents = null] = await readRevisions(git, repo, [revision]);
    if (contents === null) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    const pointer = lfsPointer(contents);
    return (pointer && (await readLfsFile(git, pointer))) ?? contents;
  }

  readDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.FileNotFound(uri);
  }

  createDirectory(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  writeFile(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  delete(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  rename(uri: vscode.Uri): never {
    throw vscode.FileSystemError.NoPermissions(uri);
  }

  /** What `uri` names, and a Git client for its repository. */
  private async open(uri: vscode.Uri) {
    const { path, query } = uri;
    const request = requestOf({ path: path.replace(/^\//, ""), query }, this.isSavedRepo);
    if (request === undefined) {
      throw vscode.FileSystemError.FileNotFound(uri);
    }
    return { ...request, git: await this.forRepo(request.repo) };
  }
}
