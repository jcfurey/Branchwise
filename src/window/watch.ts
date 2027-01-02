import { type FSWatcher, watch } from "node:fs";
import path from "node:path";

import type { GitClient } from "@/backend/gitClient";
import {
  commonDirRule,
  counts,
  findGitDirs,
  linkedGitDirRule,
  ownGitDirRule,
  type Rule
} from "@/backend/utils/watchRules";

/** Quiet time after the last event before the page is told. */
const DELAY_MS = 250;
/** The longest a steady stream of events can hold that back. */
const MAX_WAIT_MS = 2000;

/**
 * Call `changed` a moment after something in the Git directory of `git`'s repository changed that
 * the graph shows: a commit, a ref, the index or an operation in progress. Files of the work tree
 * are not watched, as the page reads those again whenever its window gets the focus.
 */
export function watchRepository(git: GitClient, changed: () => void): { dispose(): void } {
  const watchers: FSWatcher[] = [];
  let closed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let first: number | undefined;

  function count() {
    const now = performance.now();
    first ??= now;
    clearTimeout(timer);
    timer = setTimeout(
      () => {
        first = undefined;
        changed();
      },
      Math.max(0, Math.min(DELAY_MS, first + MAX_WAIT_MS - now))
    );
  }

  function start(folder: string, rule: Rule) {
    try {
      const watcher = watch(folder, { recursive: true }, (_event, name) => {
        // Without a name, something changed that the system does not name.
        if (!closed && (name === null || counts(rule, folder, path.join(folder, name)))) {
          count();
        }
      });
      // A folder that goes away ends its watcher, and the page finds out when it reads.
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch {
      // The page still reads again whenever its window gets the focus.
    }
  }

  void findGitDirs(git).then(
    ({ gitDir, commonDir }) => {
      if (closed) {
        return;
      }
      if (gitDir === commonDir) {
        start(gitDir, ownGitDirRule);
      } else {
        start(gitDir, linkedGitDirRule);
        start(commonDir, commonDirRule);
      }
    },
    () => {}
  );

  return {
    dispose() {
      closed = true;
      clearTimeout(timer);
      for (const watcher of watchers) {
        watcher.close();
      }
    }
  };
}
