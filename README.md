<div align="center">
  <img src="resources/icon.png" alt="Branchwise logo" height="128" />
  <h1>Branchwise</h1>
  <p><strong>A visual Git graph for VS Code.</strong><br />
  Read your history, focus on one branch, and run everyday Git without leaving the graph.</p>
  <p>
    <a href="https://marketplace.visualstudio.com/items?itemName=jcfurey.branchwise"><img src="https://img.shields.io/visual-studio-marketplace/v/jcfurey.branchwise?label=VS%20Code%20Marketplace" alt="VS Code Marketplace version" /></a>
    <a href="https://open-vsx.org/extension/jcfurey/branchwise"><img src="https://img.shields.io/open-vsx/v/jcfurey/branchwise?label=Open%20VSX" alt="Open VSX version" /></a>
    <a href="https://open-vsx.org/extension/jcfurey/branchwise"><img src="https://img.shields.io/open-vsx/dt/jcfurey/branchwise" alt="Open VSX downloads" /></a>
    <a href="https://github.com/jcfurey/Branchwise/actions/workflows/ci.yaml"><img src="https://img.shields.io/github/actions/workflow/status/jcfurey/Branchwise/ci.yaml?branch=main&label=CI" alt="CI status" /></a>
    <a href="LICENSE"><img src="https://img.shields.io/github/license/jcfurey/Branchwise" alt="License" /></a>
  </p>
</div>

![The Branchwise graph in VS Code's dark theme: branch and tag labels, dots for unpushed and unpulled commits, and a commit's details open with a linked issue and its changed files](docs/images/graph-dark.png)

## Install

Search for **Branchwise** in Extensions, or install it from the command line.

- [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=jcfurey.branchwise) — `code --install-extension jcfurey.branchwise`
- [Open VSX](https://open-vsx.org/extension/jcfurey/branchwise) — `codium --install-extension jcfurey.branchwise`

For an offline install, download the `.vsix` from Open VSX and choose **Extensions → ⋯ → Install from VSIX…**.
Branchwise needs VS Code 1.125 or newer, or an editor based on it, and Git 2.39 or newer. The
[forecast](docs/git-actions.md#rebase-cherry-pick-and-revert-forecast) of a rebase, cherry-pick or
revert needs Git 2.40.

Open the graph from the Branchwise button in Source Control, the status bar, or
**Branchwise: View Graph (git log)**. The **Get started with Branchwise** walkthrough shows the
basics.

## Features

**Read your history**

- One graph of branches, tags, remotes, stashes and uncommitted changes
- Commit details with formatted messages, linked issues, a file tree and per-file diffs
- Open details under the commit, or in a resizable pane docked below or beside the graph
- See which branches and tags contain a commit, and the first release it shipped in
- Hover a commit for a card with its message, author, date and change counts, or add a **+12 −3** Changes column
- Open all of a commit's or a comparison's changes in one multi-file diff editor
- Browse every file of a commit, and compare changed images side by side
- Search by message, ID, author, committer, branch, tag, date or path, or for the commits that added or removed a piece of text
- A legend of every graph symbol, and one-click ways to widen a search that finds nothing
- Go to any branch, tag or commit from the keyboard, or open it on GitHub or GitLab
- From an editor line, jump to the commit that last changed it, or list the history of the selected lines
- Dots and rings mark unpushed and unpulled commits
- See where your other worktrees are checked out, and which have uncommitted changes
- A faint line where each day's commits begin, and the topmost day named as you scroll
- An overview strip beside the scrollbar marks HEAD, branches, tags and the selection across the whole history; click it to jump there
- A mark on each branch that would conflict if merged into yours, naming the files
- A key on signed commits; their details check the GPG, SSH or X.509 signature
- Teammates' remote branches that would conflict with yours, flagged before anyone opens a pull request
- Shapes, status letters and screen-reader summaries, so colour is never the only sign, and [theme colours](docs/preferences.md#theme-colours) for the lanes

**Focus**

- Branch focus dims unrelated history, without a checkout
- A focused branch's commits that yours already has under another ID, as after a cherry-pick, are marked **applied**
- Hover a branch label to preview its history; unlabelled commits name their nearest branch
- Hide bot branches such as `dependabot/*` and `renovate/*` by name pattern
- Hide remotes one at a time; [view choices](docs/preferences.md) are kept per repository
- Compact, default or comfortable rows, and a choice of which columns show
- Pin branches to the top, list them by latest commit, and spot merged, stale and gone ones

![Branch focus in VS Code's light theme: the focused branch's history in full colour, other history dimmed, and the Branches pane with ahead and behind counts](docs/images/branch-focus-light.png)

**Work from the graph**

- Branches and tags: create, check out, rename, merge, delete, push
- Start a pull or merge request for a branch on GitHub or GitLab, pushing it first if needed
- Commits: check out, cherry-pick, revert, reset, fixup; cherry-pick or revert several in order
- Absorb staged changes: each hunk becomes a fixup for the commit that last changed its lines
- Plain and interactive rebase; push and pull previews; force-push only with a lease
- Before a rebase, cherry-pick or revert, see which commit would stop with conflicts, and in which files
- Split a commit into several, by file or by hunk, without touching the working tree
- Fast-forward every branch that is only behind its upstream, without a checkout
- Drag a commit onto your branch to cherry-pick it, or a branch onto another to merge or rebase, always confirmed first
- Stashes, conflict resolution, and continue, skip or abort for interrupted operations
- Single keys on the focused commit, such as B to create a branch; `?` lists every shortcut

**Recover and investigate**

- Reflog tab that recovers commits no branch reaches; compare refs; restore earlier file contents
- Undo the last reset, rebase, merge, amend or deletion in one click; a Safety Net lists what each destructive action replaced
- Guided bisect, merged-branch cleanup, and a Statistics tab of commits and contributors

![The Statistics tab: commit, contributor and active-day counts, a year of daily activity, and each contributor's share of the commits](docs/images/statistics-dark.png)

**Repositories**

- Multi-repository workspaces with submodules, nested repositories, remotes and worktrees
- Workspace status: what needs attention across repositories, with Fetch, Pull and Push All
- Remote - SSH, WSL, Dev Containers and Codespaces

The [user guide](docs/git-actions.md) describes every action.

## Display languages

Branchwise follows the display language of VS Code. The graph, commands, settings and
walkthrough summaries are available in English, Brazilian Portuguese, Simplified and Traditional Chinese,
Czech, Dutch, French, German, Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Polish,
Russian, Spanish, Turkish, Ukrainian and Vietnamese. The full walkthrough articles and user
guide are in English.

## Settings

All settings start with `branchwise.`.

| Setting                       | Default            | Description                                                              |
| ----------------------------- | ------------------ | ------------------------------------------------------------------------ |
| `autoCenterCommitDetailsView` | `true`             | Centre an opened commit's details vertically                             |
| `branchHoverPreview`          | `true`             | Preview a branch's history while the pointer rests on its label          |
| `commitDetailsPosition`       | `"inline"`         | Open details `"inline"` under the row, or docked `"bottom"` or `"right"` |
| `commitHoverCards`            | `true`             | Show a card about a commit when the pointer or keyboard rests on it      |
| `conflictForecast`            | `"localAndRemote"` | Branches checked for conflicts: `"localAndRemote"`, `"local"` or `"off"` |
| `dateFormat`                  | `"Date & Time"`    | Show dates as `"Date & Time"`, `"Date Only"` or `"Relative"`             |
| `dateSeparators`              | `true`             | Mark where each day begins and name the day at the top while scrolling   |
| `dateType`                    | `"Author Date"`    | Show each commit's `"Author Date"` or `"Commit Date"`                    |
| `dragAndDrop`                 | `true`             | Drag commits and branches onto branch labels                             |
| `graphColours`                | 12 colours         | Colours of the graph's lanes, in order                                   |
| `graphStyle`                  | `"rounded"`        | Lines that change lanes: `"rounded"` or `"angular"`                      |
| `initialLoadCommits`          | `300`              | Commits first loaded for a repository or branch                          |
| `issueLinks`                  | `[]`               | Link issue keys, such as Jira or Linear ones, in commit messages         |
| `loadMoreCommits`             | `100`              | Commits added by **Load Older Commits**                                  |
| `markAppliedCommits`          | `true`             | Mark a focused branch's commits whose change the checked-out branch has  |
| `maxDepthOfRepoSearch`        | `0`                | Folder depth searched for repositories                                   |
| `nestedRepoSearchDepth`       | `3`                | Folder depth searched inside each repository for nested ones             |
| `rowDensity`                  | `"default"`        | Row height: `"compact"`, `"default"` or `"comfortable"`                  |
| `overviewMarkers`             | `true`             | Show the strip of HEAD, branch, tag and selection marks beside the graph |
| `showChangesColumn`           | `false`            | Add a column of the lines each commit added and deleted                  |
| `showCurrentBranchByDefault`  | `false`            | Open showing only the checked-out branch                                 |
| `showNearestBranch`           | `true`             | Name the nearest branch after commits without a branch label             |
| `showSignatures`              | `true`             | Mark signed commits in the graph                                         |
| `showUncommittedChanges`      | `true`             | Show the uncommitted changes row                                         |
| `showWorktrees`               | `true`             | Mark the commits other worktrees have checked out                        |
| `singleKeyShortcuts`          | `true`             | Let single keys act on the focused commit row                            |
| `tabIconColourTheme`          | `"colour"`         | Graph tab icon in `"colour"` or `"grey"`                                 |

## Upgrading from (neo) Git Graph

Branchwise was called (neo) Git Graph and installed as `jcfurey.neo-git-graph`. Uninstall that
extension, or `asispts.neo-git-graph`, so that Source Control shows one graph button. On first
start, Branchwise copies your `neo-git-graph.` settings to `branchwise.`, keeping any you have
already set under the new name.

## Contributing

Report bugs and request features in [Issues](https://github.com/jcfurey/Branchwise/issues). See
[Contributing](CONTRIBUTING.md) to build, test or change Branchwise, and the
[changelog](CHANGELOG.md) for each release.

## Origins and license

Branchwise is released under the [Apache License 2.0](LICENSE). It began as a fork of
[asispts/neo-git-graph](https://github.com/asispts/neo-git-graph), which continued mhutchie's
[Git Graph](https://github.com/mhutchie/vscode-git-graph) from its last MIT-licensed commit; no
code from later, differently licensed Git Graph releases is included. All code inherited from
both projects has since been replaced; earlier versions that still contained it were released
under the MIT License with both projects' notices. Branchwise is not affiliated
with or endorsed by either project. [Provenance](docs/provenance.md) records the lineage, the
licenses at each stage, and how the inherited code was replaced.
