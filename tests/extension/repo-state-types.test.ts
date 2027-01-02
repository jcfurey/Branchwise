import { describe, expect, expectTypeOf, it } from "vitest";

import type { GitRepoSet, GitRepoState, GraphPreferences, RpcMethodMap } from "@/types";

// Compile-time checks run under `tsc -p tests`: each line below `@ts-expect-error` must be
// refused by the compiler, or the type check fails.

/** Hands `sample` back unchanged, once the compiler agrees that it is a `Shape`. */
function shaped<Shape>(sample: Shape): Shape {
  return sample;
}

type Save = RpcMethodMap["repo.save"]["params"];

const preferences = {
  branchDisplay: "focus",
  focusPaused: false,
  focusDimming: "strong",
  showRemoteBranches: true
} as const;

describe("stored records", () => {
  it("need column widths, and leave optional fields out rather than undefined", () => {
    const minimal = shaped<GitRepoState>({ columnWidths: null });
    const full = shaped<GitRepoState>({
      columnWidths: [1, 2, 3, 4],
      hiddenRemotes: ["origin"],
      graphPreferences: {
        branchDisplay: "filter",
        focusPaused: false,
        focusDimming: "subtle",
        showRemoteBranches: true
      }
    });
    // @ts-expect-error: every record says whether the table was resized.
    shaped<GitRepoState>({});
    // @ts-expect-error: no hidden remotes are spelt by leaving the field out.
    shaped<GitRepoState>({ columnWidths: null, hiddenRemotes: undefined });

    expect(Object.keys(minimal)).toEqual(["columnWidths"]);
    expect(full.hiddenRemotes).toEqual(["origin"]);
  });

  it("keep the focus target optional without admitting undefined", () => {
    const allBranches = shaped<GraphPreferences>({ ...preferences, focusBranch: "*" });
    const checkedOut = shaped<GraphPreferences>(preferences);
    // @ts-expect-error: an absent target is left out.
    shaped<GraphPreferences>({ ...preferences, focusBranch: undefined });

    expect([allBranches.focusBranch, "focusBranch" in checkedOut]).toEqual(["*", false]);
  });

  it("let a save carry any subset of the fields in its declared form", () => {
    const nothing = shaped<Save>({ repo: "/r", state: {} });
    const widths = shaped<Save>({ repo: "/r", state: { columnWidths: [5, 6, 7, 8] } });
    // @ts-expect-error: a save never resets a field to undefined.
    shaped<Save>({ repo: "/r", state: { columnWidths: undefined } });

    expect([nothing.state, widths.state]).toEqual([{}, { columnWidths: [5, 6, 7, 8] }]);
  });

  it("may lack the record of a repository", () => {
    const records: GitRepoSet = { "/work/app": { columnWidths: null } };
    const unknown = records["/work/other"];

    expectTypeOf(unknown).toEqualTypeOf<GitRepoState | undefined>();
    expect(unknown).toBeUndefined();
  });
});
