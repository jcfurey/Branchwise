import { effect, signal } from "@preact/signals";

import { host } from "@/webview/lib/host";
import { contextMenu } from "@/webview/lib/stores";

type HintState = { commitMenu?: boolean };

const initial = host.getState() as { hints?: HintState } | null;
let saved: HintState = initial?.hints ?? {};

/** The line above the graph that says where a commit's actions are. It goes once a commit menu opens. */
export const commitMenuHintDismissed = signal(saved.commitMenu === true);

export function dismissCommitMenuHint() {
  if (commitMenuHintDismissed.value) {
    return;
  }
  commitMenuHintDismissed.value = true;
  saved = { ...saved, commitMenu: true };
  const current = host.getState();
  host.setState({
    ...(typeof current === "object" && current !== null ? current : {}),
    hints: saved
  });
}

effect(() => {
  if (contextMenu.value?.source.startsWith("commit:")) {
    dismissCommitMenuHint();
  }
});
