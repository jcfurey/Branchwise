import type { RpcHandlers } from "@/backend/rpcServer";
import { copyToClipboard } from "@/extension/handlers/clipboard";
import { showGoTo } from "@/extension/handlers/go-to";
import { webviewInitialize } from "@/extension/handlers/initialize";
import { cloneRepo, initializeRepo, openFolder } from "@/extension/handlers/initialize-repo";
import { runCommand } from "@/extension/handlers/onboarding";
import { openExtensionSettings } from "@/extension/handlers/open-settings";
import { openUrl } from "@/extension/handlers/open-url";
import { scanRepos } from "@/extension/handlers/scan-repo";

/** What answers the requests that are about VS Code itself rather than about one page or Git. */
export const editorHandlers = {
  "clipboard.copy": (text) => copyToClipboard(text),
  "webview.initialize": () => webviewInitialize(),
  "git.init": () => initializeRepo(),
  "git.clone": () => cloneRepo(),
  "folder.open": () => openFolder(),
  "repo.scan": () => scanRepos(),
  "settings.open": () => openExtensionSettings(),
  "docs.open": () => runCommand("branchwise.openDocumentation"),
  "walkthrough.open": () => runCommand("branchwise.openWalkthrough"),
  "scm.show": () => runCommand("workbench.view.scm"),
  "goTo.show": (params) => showGoTo(params),
  "url.open": (url) => openUrl(url)
} satisfies Partial<RpcHandlers>;
