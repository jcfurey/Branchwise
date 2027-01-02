import { describe, expect, it, vi } from "vitest";

import { createRepoSelection, getSourceControlRepo } from "@/extension/repoSelection";

describe("Source Control repository selection", () => {
  it("uses the clicked Source Control root rather than the active editor", () => {
    const sourceControl = {
      rootUri: { fsPath: "/workspace/src/child module" } as import("vscode").Uri
    };
    expect(getSourceControlRepo(sourceControl)).toBe("/workspace/src/child module");
    expect(getSourceControlRepo()).toBeUndefined();
    expect(getSourceControlRepo({ rootUri: undefined })).toBeUndefined();
  });

  it("retains only the most recent click while the graph is loading", () => {
    const send = vi.fn();
    const selection = createRepoSelection(send);
    selection.select("/workspace/first");
    selection.select("/workspace/second");
    expect(send).not.toHaveBeenCalled();
    selection.markReady();
    expect(send.mock.calls).toEqual([["/workspace/second"]]);
  });

  it("switches an initialized graph and does not replay an old selection on another ready event", () => {
    const send = vi.fn();
    const selection = createRepoSelection(send);
    selection.markReady();
    selection.select("/workspace/first");
    selection.select("/workspace/second");
    selection.markReady();
    expect(send.mock.calls).toEqual([["/workspace/first"], ["/workspace/second"]]);
  });
});
