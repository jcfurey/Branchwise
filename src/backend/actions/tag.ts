import * as l10n from "@vscode/l10n";

import type { GitClient } from "@/backend/gitClient";
import type { ActionPayload } from "@/backend/types";
import { runGit } from "@/backend/utils/runGit";
import { requireRemote, requireTagName } from "@/backend/utils/validation";

export async function addTag(git: GitClient, input: ActionPayload<"addTag">) {
  // Git accepts a tag named HEAD, but it would make `HEAD` ambiguous in later commands.
  if (input.tagName === "HEAD") {
    throw new Error(l10n.t("Enter a valid tag name."));
  }
  await requireTagName(git, input.tagName);
  const annotation = input.lightweight
    ? // With `tag.gpgSign` set, Git would make a signed tag and wait for an editor's message.
      ["--no-sign"]
    : // By default Git drops each line that starts like a comment, such as `#123 Fix the parser`.
      ["-a", "--cleanup=whitespace", "-m", input.message];
  await git.raw(["tag", ...annotation, "--", input.tagName, input.commitHash]);
}

export async function deleteTag(git: GitClient, input: ActionPayload<"deleteTag">) {
  // Refs such as `-d` arrive through clones and fetches, so the name is not validated.
  await git.raw(["tag", "-d", "--", input.tagName]);
}

/** Push one tag, without force, so a remote tag of the same name is never replaced. */
export async function pushTag(git: GitClient, input: ActionPayload<"pushTag">) {
  await requireRemote(git, input.remote);
  await requireTagName(git, input.tagName);
  const ref = `refs/tags/${input.tagName}`;
  await runGit(git, ["push", "--", input.remote, `${ref}:${ref}`]);
}
