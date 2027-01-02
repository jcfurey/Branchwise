import { createHash, type Hash } from "node:crypto";

import type { GitClient } from "@/backend/gitClient";
import { graftState } from "@/backend/queries/graphPages";

/** A branch or a remote-tracking branch, as Git lists it. */
type ListedRef = {
  ref: string;
  hash: string;
  /** The ref that a symbolic one, such as `origin/HEAD`, stands for; empty otherwise. */
  target: string;
  /** Whether it is the checked-out branch. */
  current: boolean;
  /** The full name of the ref a local branch follows; empty without one. */
  upstream: string;
  /** When its commit was made, in seconds since 1970. */
  date: string;
};

/** What Git walks the history to tell about the local branches. */
type Walked = {
  /** How far each one is from its upstream, by ref, as in `[ahead 1, behind 2]`. */
  tracking: ReadonlyMap<string, string>;
  /** The ones HEAD contains. */
  merged: ReadonlySet<string>;
};
export type BranchRefs = { refs: ListedRef[] } & Walked;

/** Reads the branches of a repository, and remembers what does not change until a ref does. */
export type BranchReader = (git: GitClient) => Promise<BranchRefs>;

const FIELDS = [
  "%(refname)",
  "%(objectname)",
  "%(symref)",
  "%(HEAD)",
  "%(upstream)",
  "%(committerdate:unix)"
];

/**
 * List the refs that the walks depend on. One process reads them together with the tracking, so
 * that both tell of the same moment.
 */
async function listRefs(git: GitClient, withTracking: boolean) {
  const format = [...FIELDS, ...(withTracking ? ["%(upstream:track)"] : [])].join("%00");
  const output = await git.raw([
    "for-each-ref",
    `--format=${format}`,
    "refs/heads/",
    "refs/remotes/",
    // A replaced commit can have other parents.
    "refs/replace/"
  ]);
  const listing = createHash("sha256");
  const refs: ListedRef[] = [];
  const tracking = new Map<string, string>();
  for (const line of output.split("\n").filter(Boolean)) {
    const fields = line.split("\0");
    const [ref = "", hash = "", target = "", mark, upstream = "", date = "", track = ""] = fields;
    listing.update(fields.slice(0, FIELDS.length).join("\0") + "\n");
    if (!ref.startsWith("refs/replace/")) {
      refs.push({ ref, hash, target, current: mark === "*", upstream, date });
      tracking.set(ref, track);
    }
  }
  return { refs, tracking, listing };
}

/** The local branches HEAD contains, by ref, each with its commit. */
async function listMerged(git: GitClient) {
  const output = await git
    .raw(["for-each-ref", "--merged=HEAD", "--format=%(refname)%00%(objectname)", "refs/heads/"])
    // Before the first commit there is no HEAD to contain anything.
    .catch(() => "");
  return new Map(
    output
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("\0") as [string, string])
  );
}

/**
 * Whether the answers of a walk depend on nothing but the listed refs: HEAD is one of them, and
 * so is every upstream, whether or not it is gone.
 */
function listsAll(refs: ListedRef[]) {
  return (
    refs.some((ref) => ref.current) &&
    refs.every((ref) => /^(?:refs\/(?:heads|remotes)\/|$)/.test(ref.upstream))
  );
}

/**
 * A reader of branches that keeps the last answer for each folder. Listing refs is quick, but for
 * how far branches are from their upstreams, and which of them HEAD contains, Git walks the
 * history. A page reads them again whenever a file changes, mostly with every ref in its place.
 */
export function createBranchReader(): BranchReader {
  const remembered = new Map<string, Walked & { key: string }>();
  return async (git) => {
    const grafts = await graftState(git);
    /** What the walks of these refs depend on, as one short text. */
    const keyOf = (listing: Hash) =>
      listing.update(JSON.stringify([git.gitPath, grafts])).digest("hex");
    const known = grafts === null ? undefined : remembered.get(git.folder);
    if (known !== undefined) {
      const { refs, listing } = await listRefs(git, false);
      if (keyOf(listing) === known.key) {
        return { refs, tracking: known.tracking, merged: known.merged };
      }
    }
    const [{ refs, tracking, listing }, contained] = await Promise.all([
      listRefs(git, true),
      listMerged(git)
    ]);
    const merged = new Set(contained.keys());
    // A ref can move between the two processes. HEAD contains its own branch, so when every
    // commit is the same in both, they saw the same HEAD too.
    const agrees = refs.every((ref) =>
      contained.has(ref.ref) ? contained.get(ref.ref) === ref.hash : !ref.current
    );
    if (agrees && listsAll(refs) && grafts !== null && (await graftState(git)) === grafts) {
      remembered.set(git.folder, { tracking, merged, key: keyOf(listing) });
    } else {
      remembered.delete(git.folder);
    }
    return { refs, tracking, merged };
  };
}
