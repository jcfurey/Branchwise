import type {
  FileHistoryRequest,
  GitRepo,
  GitRepoState,
  RpcNotificationName,
  SidebarPane,
  WebviewConfig
} from "@/types";
import { openFileHistory, openLineHistory } from "@/webview/components/history/HistoryTools";
import {
  applyWebviewConfig,
  receiveRepoState,
  refresh,
  refreshFiles,
  selectRepo
} from "@/webview/lib/actions";
import { openGoTo, revealChoice } from "@/webview/lib/go-to";
import { loadRepoList } from "@/webview/lib/load-repos";
import { showPane } from "@/webview/lib/navigation";
import { repositoryRevision } from "@/webview/lib/repository-actions";
import { selectedRepo } from "@/webview/lib/stores";
import { repoListStore } from "@/webview/lib/stores/repo-list.store";

type Fields = Record<string, unknown>;

/** The panes a notification may open. Typed by `SidebarPane`, so a new pane must be added here. */
const panes: Record<SidebarPane, true> = { refs: true, workspace: true };

/**
 * One handler per notification. Each checks its own payload and ignores one it cannot use, as
 * unknown names are ignored.
 */
const notifications: Record<RpcNotificationName, (message: unknown) => void> = {
  "view.showPane": (message) => {
    if (isFields(message) && isPane(message.pane)) {
      showPane(message.pane);
    }
  },
  "view.goTo": () => {
    openGoTo();
  },
  "view.reveal": (message) => {
    if (isFields(message) && typeof message.repo === "string" && typeof message.hash === "string") {
      revealChoice(message.repo, message.hash, message.details === true);
    }
  },
  "repo.select": (message) => {
    if (isRepo(message)) {
      // Offer the repository first, so that the picker can show the one being selected.
      repoListStore.add(message);
      selectRepo(message.path);
    }
  },
  "repo.rescan": () => {
    // Not awaited: the scan never rejects, and keeps its own error for the picker. The Workspace
    // pane lists the same repositories with a read of its own, which the revision starts again.
    void loadRepoList().then(() => {
      repositoryRevision.value++;
    });
  },
  "config.changed": (message) => {
    // The extension sends its whole configuration. Beyond being an object, it is trusted.
    if (isFields(message)) {
      applyWebviewConfig(message as WebviewConfig);
    }
  },
  "repo.updated": (message) => {
    // The extension echoes the path the webview selected, so an exact match is enough.
    if (
      isFields(message) &&
      typeof message.path === "string" &&
      message.path === selectedRepo.value
    ) {
      if (message.workTree === true) {
        refreshFiles();
      } else {
        refresh();
      }
    }
  },
  "repo.state": (message) => {
    if (isFields(message) && typeof message.repo === "string" && isFields(message.state)) {
      receiveRepoState(message.repo, message.state as GitRepoState);
    }
  },
  "view.history": (message) => {
    if (isFields(message) && typeof message.repo === "string" && typeof message.path === "string") {
      const { repo, path, lines, revision } = message as FileHistoryRequest;
      // Switching restores the repository's own saved search, so it must come before this one.
      selectRepo(repo);
      if (lines === undefined) {
        openFileHistory(path);
      } else {
        openLineHistory(path, lines.start, lines.end, revision);
      }
    }
  },
  "view.refresh": () => {
    refresh();
  }
};

/** Pass a notification from the host to the action it names. */
export function receiveNotification(name: string, message: unknown): void {
  // The host and the page may come from different builds, so an unknown name is no error.
  if (Object.hasOwn(notifications, name)) {
    notifications[name as RpcNotificationName](message);
  }
}

/** A plain object, as opposed to `null`, a primitive or an array. */
function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPane(value: unknown): value is SidebarPane {
  return typeof value === "string" && Object.hasOwn(panes, value);
}

function isRepo(value: unknown): value is GitRepo {
  return isFields(value) && typeof value.name === "string" && typeof value.path === "string";
}
