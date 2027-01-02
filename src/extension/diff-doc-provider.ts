import { createHash } from "node:crypto";
import { isAbsolute, join, sep } from "node:path";

import * as vscode from "vscode";

import type { GitClient } from "@/backend/gitClient";
import { readRevisions } from "@/backend/queries/revisions";
import type { Revision } from "@/backend/queries/revisions";
import { lacksFileContents } from "@/backend/utils/partialClone";
import { normalizeRepoPath } from "@/backend/utils/repoPath";

/**
 * Read-only `branchwise:` documents: a file as it was at a commit (or at the commit's first
 * parent), or a Git object by ID. The URI keeps the file path as its path and the rest in its
 * query, `commit=<id>[^]&repo=<folder>[&blob=1]`, each value escaped with `encodeURIComponent`.
 * VS Code stores the URIs of open editors across restarts, so that format must not change.
 */

/** A full SHA-1 or SHA-256 object ID, lowercase as Git prints it. */
const OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** The ID callers pass for a side of a comparison that has no file. */
const NO_OBJECT = "0".repeat(40);

/**
 * Keys (from `normalizeRepoPath`) of every repository a URI was built for in this process. The
 * provider serves these without asking about saved state. It is shared by all providers and
 * never shrinks, so documents stay loadable for as long as the extension host runs.
 */
const builtFor = new Set<string>();

function historyUri(repo: string, path: string, commit: string, extra: string) {
  builtFor.add(normalizeRepoPath(repo));
  return vscode.Uri.from({
    scheme: DiffDocProvider.scheme,
    // A backslash separates folders only on Windows; elsewhere it can be part of a file name.
    path: sep === "\\" ? path.replaceAll("\\", "/") : path,
    query: `commit=${encodeURIComponent(commit)}&repo=${encodeURIComponent(repo)}${extra}`
  });
}

/**
 * The document for `path`, relative to the root of `repo`, at `commit`. A `commit` ending in `^`
 * names its first parent's version; 40 zeros make an empty document.
 */
export function encodeDiffDocUri(repo: string, path: string, commit: string): vscode.Uri {
  return historyUri(repo, path, commit, "");
}

/**
 * The document holding the Git object `blob` of `repo`, named `path` for the tab title and the
 * language. `null` makes an empty document.
 */
export function encodeDiffBlobUri(repo: string, path: string, blob: string | null): vscode.Uri {
  return historyUri(repo, path, blob ?? NO_OBJECT, "&blob=1");
}

/**
 * The query's arguments by name. Names are compared as written; values are unescaped, and one
 * that cannot be unescaped is skipped. A name given twice keeps its last readable value.
 */
function queryArguments(query: string) {
  const values = new Map<string, string>();
  for (const argument of query.split("&")) {
    const equals = argument.indexOf("=");
    if (equals === -1) {
      continue;
    }
    try {
      values.set(argument.slice(0, equals), decodeURIComponent(argument.slice(equals + 1)));
    } catch {
      // A broken escape sequence, such as a truncated UTF-8 byte sequence.
    }
  }
  return values;
}

/** The parts of a `branchwise:` URI. `blob` is present, and true, only for object documents. */
export function decodeDiffDocUri(uri: Pick<vscode.Uri, "path" | "query">): {
  filePath: string;
  commit: string | undefined;
  repo: string | undefined;
  blob?: boolean;
} {
  const values = queryArguments(uri.query);
  const parts = { filePath: uri.path, commit: values.get("commit"), repo: values.get("repo") };
  return values.get("blob") === "1" ? { ...parts, blob: true } : parts;
}

/** Whether `id` is a full object ID other than the all-zero one that stands for "no file". */
function isObjectId(id: string) {
  return OBJECT_ID.test(id) && !/^0+$/.test(id);
}

/**
 * What to ask Git for, or undefined when the URI does not name an object by its full ID.
 * Symbolic names, abbreviations and every suffix but a single `^` are refused, so no part of a
 * URI can become an option or a revision expression.
 */
function revisionOf(document: ReturnType<typeof decodeDiffDocUri>): Revision | undefined {
  const { filePath, commit = "", blob } = document;
  if (blob) {
    return isObjectId(commit) ? { id: commit, path: null } : undefined;
  }
  const id = commit.endsWith("^") ? commit.slice(0, -1) : commit;
  // Without a path, Git would list the commit's whole tree.
  return isObjectId(id) && filePath ? { id: commit, path: filePath } : undefined;
}

/**
 * The repository folder a URI asks from, as it is written there, and what it asks for. Undefined
 * for a URI that names neither properly, and for a repository no URI was built for in this
 * process, unless `isSavedRepo` says that the extension saved its state.
 */
export function requestOf(
  uri: Pick<vscode.Uri, "path" | "query">,
  isSavedRepo: (repo: string) => boolean
): { repo: string; revision: Revision; filePath: string } | undefined {
  const document = decodeDiffDocUri(uri);
  const { repo, filePath } = document;
  const revision = revisionOf(document);
  if (revision === undefined || repo === undefined || !isAbsolute(repo)) {
    return undefined;
  }
  const key = normalizeRepoPath(repo);
  return builtFor.has(key) || isSavedRepo(key) ? { repo, revision, filePath } : undefined;
}

/** The ID Git gives `bytes` as a file, in a repository whose IDs are as long as `like`. */
function objectId(bytes: Buffer, like: string) {
  const algorithm = like.replace("^", "").length === 64 ? "sha256" : "sha1";
  return createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

/**
 * `bytes` as text, read as VS Code would read `file`: in the encoding its settings give that
 * file, or the one it guesses from the content. A diff sets a version from Git beside the file
 * on disk, or beside another version; read as UTF-8 whatever the file is, each line with a
 * letter outside ASCII would show as changed against the file VS Code opened in its own
 * encoding. Content VS Code takes for binary, by the zero bytes in it, and refuses to decode has
 * no text to show and can be of any size: one line stands for it, which differs from that of any
 * other content.
 */
async function textOf(bytes: Buffer, file: string, revision: Revision) {
  try {
    return await vscode.workspace.decode(bytes, { uri: vscode.Uri.file(file) });
  } catch {
    if (!bytes.includes(0)) {
      return bytes.toString("utf8");
    }
    const id = objectId(bytes, revision.id);
    return `${vscode.l10n.t("Binary file, {0} bytes, Git object {1}", bytes.length, id)}\n`;
  }
}

/** The most documents one Git process reads, which holds all of them in memory until it is done. */
const BATCH_LIMIT = 100;

/** Makes a Git client for a repository folder, or promises one where it cannot be made yet. */
export type ClientFor = (repo: string) => GitClient | Promise<GitClient>;

/** A document to read, and where its contents go: null for one there is nothing to read of. */
type Waiting = { revision: Revision; resolve: (contents: Buffer | null) => void };

/** What is still to be read from one repository, and the client that reads it. */
type Queue = { client: GitClient | Promise<GitClient>; waiting: Waiting[] };

/**
 * Serves `branchwise:` documents from Git. Anything it refuses, and anything that fails, is an
 * empty document: added and deleted files rely on that for the missing side of a diff.
 */
export class DiffDocProvider implements vscode.TextDocumentContentProvider {
  static scheme = "branchwise";

  private readonly forRepo: ClientFor;
  private readonly isSavedRepo: (repo: string) => boolean;
  /** What Git printed for each open document, by the URI's string form. */
  private readonly contents = new Map<string, string>();
  /** Git runs still going, by the same key, so that a repeated request joins the first. */
  private readonly running = new Map<string, Promise<string>>();
  /** The repositories being read, by the folder as written, with what is still to be read. */
  private readonly queues = new Map<string, Queue>();
  // Documents never change, so this never fires; VS Code subscribes to it all the same.
  private readonly changes = new vscode.EventEmitter<vscode.Uri>();
  private readonly closeListener: vscode.Disposable;
  private disposed = false;

  /**
   * `forRepo` makes a Git client for a repository folder, as written in the URI. `isSavedRepo`
   * says whether the extension saved state for a repository key; it lets editors restored from
   * an earlier session load repositories that no URI was built for yet in this one.
   */
  constructor(forRepo: ClientFor, isSavedRepo: (repo: string) => boolean) {
    this.forRepo = forRepo;
    this.isSavedRepo = isSavedRepo;
    this.closeListener = vscode.workspace.onDidCloseTextDocument((document) =>
      this.forget(document.uri.toString())
    );
  }

  get onDidChange(): vscode.Event<vscode.Uri> {
    return this.changes.event;
  }

  provideTextDocumentContent(uri: vscode.Uri): string | Thenable<string> {
    if (this.disposed) {
      return "";
    }
    // Nothing reaches VS Code as an error: not a malformed URI, and not a failing callback.
    try {
      const key = uri.toString();
      return this.contents.get(key) ?? this.running.get(key) ?? this.load(key, uri);
    } catch {
      return "";
    }
  }

  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.closeListener.dispose();
    this.changes.dispose();
    this.contents.clear();
    this.running.clear();
  }

  private load(key: string, uri: vscode.Uri): string | Promise<string> {
    const request = requestOf(uri, this.isSavedRepo);
    if (request === undefined) {
      return "";
    }
    const { repo, revision, filePath } = request;
    const output = this.read(repo, revision).then((contents) =>
      contents === null ? undefined : textOf(contents, join(repo, filePath), revision)
    );
    const run: Promise<string> = output.then(
      (text) => this.finish(key, run, text),
      () => this.finish(key, run, undefined)
    );
    this.running.set(key, run);
    return run;
  }

  /**
   * Read `revision`, together with whatever else is asked of the same repository before Git
   * starts, or while it answers. VS Code asks for both sides of every file of a multi-file diff
   * at once. With a process for each, a large commit would hold up every extension for seconds.
   */
  private read(repo: string, revision: Revision): Promise<Buffer | null> {
    let queue = this.queues.get(repo);
    if (queue === undefined) {
      const started = { client: this.forRepo(repo), waiting: [] };
      this.queues.set(repo, started);
      setTimeout(() => void this.drain(repo, started), 0);
      queue = started;
    }
    const { waiting } = queue;
    return new Promise((resolve) => waiting.push({ revision, resolve }));
  }

  /** Read what is waiting in `queue`, and what joins it meanwhile. Nothing here rejects. */
  private async drain(repo: string, { client, waiting }: Queue) {
    const git = await Promise.resolve(client).catch(() => null);
    if (git === null) {
      this.queues.delete(repo);
      waiting.forEach(({ resolve }) => resolve(null));
      return;
    }
    if (await lacksFileContents(git).catch(() => false)) {
      // Each of these can be a download, which takes long and may never end. So each is answered
      // by itself, and what is asked for from now on does not wait for them.
      this.queues.delete(repo);
      for (const { revision, resolve } of waiting) {
        void readRevisions(git, repo, [revision], true).then(
          ([contents = null]) => resolve(contents),
          () => resolve(null)
        );
      }
      return;
    }
    while (waiting.length > 0) {
      const batch = waiting.splice(0, BATCH_LIMIT);
      const revisions = batch.map(({ revision }) => revision);
      // The next batch waits for this one, so that they never add up.
      // eslint-disable-next-line no-await-in-loop
      const contents = await readRevisions(git, repo, revisions).catch(() => []);
      for (const [index, { resolve }] of batch.entries()) {
        resolve(contents[index] ?? null);
      }
    }
    this.queues.delete(repo);
  }

  /**
   * Settle `run`. Its output is kept only when Git succeeded and `run` is still the current one
   * for `key`: a close event or `dispose()` since it started means nobody will ask again.
   */
  private finish(key: string, run: Promise<string>, text: string | undefined) {
    if (this.running.get(key) === run) {
      this.running.delete(key);
      if (text !== undefined) {
        this.contents.set(key, text);
      }
    }
    return text ?? "";
  }

  private forget(key: string) {
    this.contents.delete(key);
    this.running.delete(key);
  }
}
