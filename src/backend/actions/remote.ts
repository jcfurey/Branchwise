import type { SimpleGit } from "simple-git";

import type { ActionPayload } from "@/backend/types";
import { runGit } from "@/backend/utils/runGit";
import { requireRemote } from "@/backend/utils/validation";

export async function fetchRemote(git: SimpleGit, input: ActionPayload<"fetchRemote">) {
  const prune = input.prune ? "--prune" : "--no-prune";
  if (input.remote === null) {
    await runGit(git, ["fetch", "--all", prune]);
    return;
  }
  await requireRemote(git, input.remote);
  await runGit(git, ["fetch", prune, "--", input.remote]);
}
