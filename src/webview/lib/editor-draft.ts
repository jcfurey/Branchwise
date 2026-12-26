/** What was arranged in the last editor whose action was refused, and the plan it was made for. */
let draft: { key: string; work: unknown } | undefined;

const keyOf = (repo: string, plan: object) => JSON.stringify([repo, plan]);

/**
 * Keep what an editor sent for `plan` when the action was refused. Sending closes the editor, so
 * its work would be gone with it. The editor does not open again by itself: what refused the
 * action may have to be dealt with first, such as a conflict or a file that is not committed.
 */
export function keepDraft(repo: string, plan: object, work: unknown): void {
  draft = { key: keyOf(repo, plan), work };
}

/**
 * The work kept for this very plan, for the editor that opens on it. It is handed out once, so
 * closing that editor gives it up. A plan that offers anything else is another state of the
 * branch, which the work may not fit.
 */
export function takeDraft<Work>(repo: string, plan: object): Work | undefined {
  if (draft?.key !== keyOf(repo, plan)) {
    return undefined;
  }
  const { work } = draft;
  draft = undefined;
  return work as Work;
}
