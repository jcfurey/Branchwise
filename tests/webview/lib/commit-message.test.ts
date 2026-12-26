// @vitest-environment jsdom
import { h, render } from "preact";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import type { RepositoryState } from "@/backend/types";
import {
  CommitMessage,
  type IssueTracker,
  issueTracker,
  repositoryTracker
} from "@/webview/lib/commit-message";

import { setupWebviewTest } from "@tests/webview/test-utils";

describe("issueTracker", () => {
  it.each([
    ["https://github.com/owner/repo.git", "github", "https://github.com/owner/repo"],
    ["https://www.GitHub.com/owner/repo/", "github", "https://github.com/owner/repo"],
    ["git@github.com:owner/repo.git", "github", "https://github.com/owner/repo"],
    ["ssh://git@github.com/owner/repo", "github", "https://github.com/owner/repo"],
    ["https://gitlab.com/group/sub/project.git", "gitlab", "https://gitlab.com/group/sub/project"],
    ["https://www.gitlab.example:8443/g/p.git", "gitlab", "https://www.gitlab.example:8443/g/p"],
    [
      "ssh://git@gitlab.example.com:2222/team/project.git",
      "gitlab",
      "https://gitlab.example.com/team/project"
    ],
    ["git@gitlab.example.com:team/project", "gitlab", "https://gitlab.example.com/team/project"],
    // Hosts that serve SSH, but no pages, under a name of its own.
    ["ssh://git@ssh.github.com:443/owner/repo.git", "github", "https://github.com/owner/repo"],
    ["git@ssh.github.com:owner/repo.git", "github", "https://github.com/owner/repo"],
    [
      "ssh://git@altssh.gitlab.com:443/group/project.git",
      "gitlab",
      "https://gitlab.com/group/project"
    ],
    ["git@ssh.gitlab.gnome.org:GNOME/gtk.git", "gitlab", "https://gitlab.gnome.org/GNOME/gtk"],
    ["git+ssh://git@SSH.gitlab.example.org/g/p", "gitlab", "https://gitlab.example.org/g/p"],
    // A web address, and a name that would be left without a domain, are used as written.
    ["https://ssh.gitlab.example.com/g/p.git", "gitlab", "https://ssh.gitlab.example.com/g/p"],
    ["git@ssh.gitlab:g/p.git", "gitlab", "https://ssh.gitlab/g/p"]
  ])("reads %s as a %s repository at %s", (url, kind, base) => {
    expect(issueTracker(url)).toMatchObject({ kind, base });
  });

  it.each([
    "https://bitbucket.org/owner/repo.git",
    "/srv/git/repo.git",
    "file:///srv/git/repo.git",
    "C:\\repos\\project",
    "https://github.com/owner",
    "not a url"
  ])("knows no tracker for %s", (url) => {
    expect(issueTracker(url)).toBeNull();
  });
});

describe("repositoryTracker", () => {
  const state = (patch: Partial<RepositoryState>): RepositoryState => ({
    remotes: [],
    pushDefault: null,
    branches: [],
    remoteBranches: [],
    tags: [],
    worktrees: [],
    head: "main",
    operation: null,
    conflicts: [],
    staged: 0,
    ...patch
  });
  const remote = (name: string, url: string) => ({ name, fetchUrls: [url], pushUrls: [] });
  const branch = (name: string, upstream: string) => ({
    name,
    hash: "a".repeat(40),
    upstream,
    ahead: 0,
    behind: 0,
    gone: false,
    date: 0,
    merged: false
  });

  it("follows the checked-out branch's remote, then origin, then the first remote", () => {
    const remotes = [
      remote("fork", "git@github.com:me/repo.git"),
      remote("origin", "git@github.com:them/repo.git"),
      remote("lab", "git@gitlab.com:team/repo.git")
    ];
    expect(
      repositoryTracker(state({ remotes, branches: [branch("main", "lab/main")] }))?.base
    ).toBe("https://gitlab.com/team/repo");
    expect(repositoryTracker(state({ remotes }))?.base).toBe("https://github.com/them/repo");
    expect(repositoryTracker(state({ remotes: [remotes[0]!, remotes[2]!] }))?.base).toBe(
      "https://github.com/me/repo"
    );
    expect(repositoryTracker(state({}))).toBeNull();
    expect(repositoryTracker(null)).toBeNull();
  });

  it.each([
    // A shorthand that Git resolves, also one whose name looks like a host.
    ["gh:owner/repo", "git@github.com:owner/repo", "https://github.com/owner/repo"],
    ["gitlab:team/repo", "https://gitlab.example/team/repo", "https://gitlab.example/team/repo"],
    // A mirror that Git downloads from in place of the known host.
    ["https://github.com/o/r", "https://mirror.example/github/o/r", "https://github.com/o/r"],
    ["https://github.com/o/r", undefined, "https://github.com/o/r"],
    // Git uses SSH in place of a web address, which alone says how to reach the pages.
    [
      "http://gitlab.example:8080/team/repo.git",
      "ssh://git@gitlab.example:2222/team/repo.git",
      "http://gitlab.example:8080/team/repo"
    ],
    ["https://github.com/o/r", "https://gitlab.example/mirrors/r", "https://github.com/o/r"]
  ])("follows %s, which Git resolves to %s, to %s", (written, resolvedUrl, base) => {
    const origin = { ...remote("origin", written), ...(resolvedUrl && { resolvedUrl }) };
    expect(repositoryTracker(state({ remotes: [origin] }))?.base).toBe(base);
  });
});

describe("CommitMessage", () => {
  let container: HTMLDivElement;
  // The settings, with no custom issue links, so only the built-in forms are made.
  beforeAll(() => setupWebviewTest());
  beforeEach(() => {
    container = document.createElement("div");
    document.body.append(container);
  });
  afterEach(() => {
    render(null, container);
    container.remove();
  });

  const github: IssueTracker = {
    kind: "github",
    origin: "https://github.com",
    base: "https://github.com/owner/repo"
  };
  const gitlab: IssueTracker = {
    kind: "gitlab",
    origin: "https://gitlab.com",
    base: "https://gitlab.com/group/project"
  };
  const show = (body: string, tracker: IssueTracker | null = github) => {
    render(h(CommitMessage, { body, tracker }), container);
    return container;
  };
  const links = () =>
    [...container.querySelectorAll("a")].map((link) => [link.textContent, link.href]);

  it("keeps the text, and its line breaks, exactly as written", () => {
    const body = "Subject <b>not bold</b>\n\n- one\n- two & three";
    expect(show(body).textContent).toBe(body);
    expect(container.querySelector("p b")).toBeNull();
    expect(container.querySelector("p")!.className).toContain("whitespace-pre-wrap");
  });

  it("styles inline code, bold and italic, but not snake_case or a lone asterisk", () => {
    show("Use `git log` **now**, *please*: snake_case_name and 2 * 3 * 4");
    expect(container.querySelector("code")!.textContent).toBe("git log");
    expect(container.querySelector("b")!.textContent).toBe("now");
    expect(container.querySelector("i")!.textContent).toBe("please");
    expect(container.querySelectorAll("i")).toHaveLength(1);
    expect(container.textContent).toBe("Use git log now, please: snake_case_name and 2 * 3 * 4");
  });

  it("links web addresses without the punctuation that ends a sentence", () => {
    show("See https://example.com/a_(b)?q=1#x. Or (http://example.org/path), then stop.");
    expect(links()).toEqual([
      ["https://example.com/a_(b)?q=1#x", "https://example.com/a_(b)?q=1#x"],
      ["http://example.org/path", "http://example.org/path"]
    ]);
  });

  it("links issue references to GitHub", () => {
    show("Fixes #12 and GH-3, see other/repo#4; not a#5, &#6; or !7\nhttps://x.test/#8");
    expect(links()).toEqual([
      ["#12", "https://github.com/owner/repo/issues/12"],
      ["GH-3", "https://github.com/owner/repo/issues/3"],
      ["other/repo#4", "https://github.com/other/repo/issues/4"],
      ["https://x.test/#8", "https://x.test/#8"]
    ]);
  });

  it("links issues and merge requests to GitLab", () => {
    show("Closes #12 and !34 and group/sub/proj#5, not GH-3", gitlab);
    expect(links()).toEqual([
      ["#12", "https://gitlab.com/group/project/-/issues/12"],
      ["!34", "https://gitlab.com/group/project/-/merge_requests/34"],
      ["group/sub/proj#5", "https://gitlab.com/group/sub/proj/-/issues/5"]
    ]);
  });

  it("preserves the web origin for local and cross-project GitLab issues", () => {
    const tracker = issueTracker("http://gitlab.example:8443/team/project.git");
    show("#1 and group/other#2", tracker);
    expect(links()).toEqual([
      ["#1", "http://gitlab.example:8443/team/project/-/issues/1"],
      ["group/other#2", "http://gitlab.example:8443/group/other/-/issues/2"]
    ]);
  });

  it("links no references without a known tracker, but still links addresses", () => {
    show("Fixes #12 at https://example.com", null);
    expect(links()).toEqual([["https://example.com", "https://example.com/"]]);
  });

  it("sets fenced code apart and leaves an unclosed fence as text", () => {
    show("Before\n```\nconst a = `b` **c**;\n#1\n```\nAfter #2\n~~~\nopen");
    expect(container.querySelector("pre")!.textContent).toBe("const a = `b` **c**;\n#1");
    expect(container.querySelector("pre a, pre b, pre code")).toBeNull();
    expect([...container.querySelectorAll("p")].map((p) => p.textContent)).toEqual([
      "Before",
      "After #2\n~~~\nopen"
    ]);
    expect(links()).toEqual([["#2", "https://github.com/owner/repo/issues/2"]]);
  });

  it("reads a message with hundreds of references once, not once for each of them", () => {
    // A release commit lists every change it gathers. Each rule used to search the rest of the
    // paragraph again after every reference, which for thousands of them took seconds. Counted
    // here, where time would depend on the machine: the searches of the paragraph itself.
    const count = 500;
    const lines = Array.from({ length: count }, (_, index) => `- Fix the thing (#${index + 1})`);
    const paragraph = lines.join("\n");
    const exec = vi.spyOn(RegExp.prototype, "exec");
    try {
      show(paragraph);
      const searches = exec.mock.calls.filter(([text]) => text === paragraph).length;
      // One for each reference, and a last one for each rule that then finds no more.
      expect(searches).toBeLessThan(count + 50);
    } finally {
      exec.mockRestore();
    }

    const made = links();
    expect(made).toHaveLength(count);
    expect(made[0]).toEqual(["#1", "https://github.com/owner/repo/issues/1"]);
    expect(made.at(-1)).toEqual([`#${count}`, `https://github.com/owner/repo/issues/${count}`]);
    expect(container.textContent).toBe(paragraph);
  });

  it("gives each place to the form that starts first, whatever was found beyond it", () => {
    // What a rule found further on stays good while the text before it is used up, and a
    // match that something else covered is looked for again after it.
    show("`#1` then #2, **bold #3** and *it* https://x.test/#4 `code` #5 !6 GH-7");
    expect(links()).toEqual([
      ["#2", "https://github.com/owner/repo/issues/2"],
      ["https://x.test/#4", "https://x.test/#4"],
      ["#5", "https://github.com/owner/repo/issues/5"],
      ["GH-7", "https://github.com/owner/repo/issues/7"]
    ]);
    expect([...container.querySelectorAll("code")].map((code) => code.textContent)).toEqual([
      "#1",
      "code"
    ]);
    expect(container.querySelector("b")!.textContent).toBe("bold #3");
    expect(container.querySelector("i")!.textContent).toBe("it");
    expect(container.textContent).toBe(
      "#1 then #2, bold #3 and it https://x.test/#4 code #5 !6 GH-7"
    );
  });
});
