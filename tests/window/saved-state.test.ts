import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, it } from "vitest";

import type { GitRepoState } from "@/types";
import { createSavedState, stateFolder } from "@/window/saved-state";

import { onWindows, sandbox } from "@tests/backend/sandbox";

const box = sandbox();
const record = (width: number) => ({ columnWidths: [width] }) as unknown as GitRepoState;

it("keeps its file where each system keeps such files", () => {
  const home = path.join("/", "home", "me");
  expect(stateFolder("darwin", {}, home)).toBe(
    path.join(home, "Library", "Application Support", "Branchwise")
  );
  expect(stateFolder("linux", {}, home)).toBe(path.join(home, ".local", "state", "branchwise"));
  const state = path.join("/", "state");
  expect(stateFolder("linux", { XDG_STATE_HOME: state }, home)).toBe(
    path.join(state, "branchwise")
  );
  expect(stateFolder("linux", { XDG_STATE_HOME: "" }, home)).toContain(home);
  expect(stateFolder("win32", { LOCALAPPDATA: state }, home)).toBe(path.join(state, "Branchwise"));
});

it("gives back what was saved, in a file only the user can read", () => {
  const folder = path.join(box.folder(), "new", "folder");
  const state = createSavedState(folder);
  expect(state.getRepos()).toEqual({});
  state.saveRepos({ "/a": record(1) });
  expect(createSavedState(folder).getRepos()).toEqual({ "/a": record(1) });
  expect(readdirSync(folder)).toEqual(["repositories.json"]);
  if (!onWindows) {
    expect(statSync(path.join(folder, "repositories.json")).mode & 0o077).toBe(0);
  }
});

it("starts afresh from a damaged file", () => {
  const folder = box.folder();
  for (const text of ["{", "[1]", "null", ""]) {
    writeFileSync(path.join(folder, "repositories.json"), text);
    expect(createSavedState(folder).getRepos()).toEqual({});
  }
});

it("saves only its own changes over those of another window", () => {
  const folder = box.folder();
  const first = createSavedState(folder);
  first.getRepos();
  first.saveRepos({ "/a": record(1), "/b": record(1), "/c": record(1) });

  const second = createSavedState(folder);
  const seen = second.getRepos();
  const mine = first.getRepos();
  first.saveRepos({ ...mine, "/a": record(2), "/d": record(2) });
  const { "/c": _removed, ...rest } = seen;
  second.saveRepos({ ...rest, "/b": record(3) });

  expect(JSON.parse(readFileSync(path.join(folder, "repositories.json"), "utf8"))).toEqual({
    "/a": record(2),
    "/b": record(3),
    "/d": record(2)
  });
});
