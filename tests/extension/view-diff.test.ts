import { expect, it, vi } from "vitest";

import { logger } from "@/extension/util/logger";
import type { DiffRequest } from "@/types";

import { hostPage } from "@tests/extension/host-page";

const commands = vi.hoisted(() => ({ executeCommand: vi.fn() }));

vi.mock("vscode", () => ({
  l10n: { t: (message: string, value = "") => message.replace("{0}", value) },
  commands,
  Uri: { from: (parts: object) => parts }
}));
vi.mock("@/extension/watchers/git-repo.watcher");
vi.mock("@/extension/util/logger");

const HASH = "0123456789abcdef0123456789abcdef01234567";

const viewDiff = (type: DiffRequest["type"], oldFilePath: string, newFilePath: string) =>
  hostPage().request("diff.open", {
    repo: "/repo",
    commitHash: HASH,
    oldFilePath,
    newFilePath,
    type
  });

it.each([
  ["A", "dir/new.txt", "dir/new.txt", "new.txt (Added by 01234567)"],
  ["D", "old/gone/old.txt", "old/gone/old.txt", "old.txt (Deleted by 01234567)"],
  ["M", "m.txt", "m.txt", "m.txt (01234567^ ↔ 01234567)"],
  ["R", "a/from.txt", "b/to.txt", "to.txt (01234567^ ↔ 01234567)"]
] as const)(
  "titles the diff of a change of type %s after its file",
  async (type, from, to, title) => {
    expect(await viewDiff(type, from, to)).toEqual({ result: null, error: null });

    expect(commands.executeCommand).toHaveBeenCalledExactlyOnceWith(
      "vscode.diff",
      expect.objectContaining({ path: from, query: `commit=${HASH}%5E&repo=%2Frepo` }),
      expect.objectContaining({ path: to, query: `commit=${HASH}&repo=%2Frepo` }),
      title,
      { preview: true }
    );
  }
);

it("logs a diff that VS Code refused to open, and tells the page", async () => {
  const refusal = new Error("no editor");
  commands.executeCommand.mockRejectedValueOnce(refusal);

  const message = "Unable to open the diff of a at 01234567";
  expect(await viewDiff("M", "a", "a")).toEqual({ result: null, error: { message } });
  expect(logger.error).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining("diff.open"),
    expect.objectContaining({ message, cause: refusal })
  );
});
