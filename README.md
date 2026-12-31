# <img src="resources/icon.png" width="26" height="26" alt="" /> Branchwise

**A Git graph for VS Code.** Follow a branch without checking it out, spot merge conflicts, and undo a reset.

[**VS Code Marketplace**](https://marketplace.visualstudio.com/items?itemName=jcfurey.branchwise) · [**Open VSX**](https://open-vsx.org/extension/jcfurey/branchwise) · [Guide](docs/git-actions.md) · [Changelog](CHANGELOG.md)

![Branchwise in a dark theme. The graph shows main two commits ahead and one behind origin. The selected commit’s details and changed files are docked below.](docs/images/graph-dark.png)

## Get started

1. Search for **Branchwise** in Extensions and install `jcfurey.branchwise`, or
   [install from a terminal or VSIX](#install).
2. Open a trusted workspace with a Git repository. Click **Branchwise** in Source Control or the
   status bar, or run **Branchwise: View Graph (git log)** from the Command Palette.
3. Select a commit to see its files, then select a file to open the diff. Right-click a commit or
   branch for actions. Press `?` in the graph for [keyboard shortcuts](docs/git-actions.md#keyboard-navigation-and-activity).

Requires VS Code 1.125+ or a compatible editor and Git 2.39+. Previews for
[rebase, cherry-pick and revert](docs/git-actions.md#rebase-cherry-pick-and-revert-forecast)
require Git 2.40+.

## Follow a branch

Right-click a branch and choose **Focus This Branch**. Its history stays in colour while
unrelated commits fade. In the example below, you can trace `feature/offline-maps` back to
`v1.2.0` while `main` stays checked out.

![The Branches pane and graph in a light theme. The green lane follows feature/offline-maps back to v1.2.0 while main remains checked out.](docs/images/branch-focus-light.png)

Hover over a branch for a quick preview. To cut down on clutter, hide individual remotes or
[hide branches by name](docs/git-actions.md#hiding-branches-by-name) with patterns like `dependabot/*`.

## Find a change

Press `/` to [search the full history](docs/git-actions.md#search-file-history-and-comparison),
including commits the graph hasn’t loaded yet.

| To find                                       | Try                                                                              |
| --------------------------------------------- | -------------------------------------------------------------------------------- |
| Commits that added or removed a function call | `changes:"parseConfig("`                                                         |
| Changes to a folder by one author             | `author:"Mei Chen" path:src/routes`                                              |
| The history of a few lines                    | Select them in the editor and run **Branchwise: Show History of Selected Lines** |

## Work from the graph

- **Review a merge.** Hover over a [conflict mark](docs/git-actions.md#conflict-forecast) to
  see which files would conflict. Fetch first to check the latest remote commits.
- **Prepare a branch for review.** Split a commit by file or hunk, reorder commits with
  [interactive rebase](docs/git-actions.md#rebasing), then open a pull request on GitHub or a merge request on GitLab.
- **Recover a commit.** Use [Undo and the Safety Net](docs/git-actions.md#undo-and-the-safety-net)
  for recent local operations. To rescue a commit after deleting a branch, find it in **Reflog**
  and choose **Create Recovery Branch**.
- **Manage several repositories.** The [Workspace pane](docs/git-actions.md#workspace-and-submodules)
  shows branches, changes and sync status across repositories and submodules. Branchwise also
  works with Remote - SSH, WSL, Dev Containers and Codespaces.

[Compare revisions](docs/git-actions.md#search-file-history-and-comparison) · [Find a regression with bisect](docs/git-actions.md#finding-regressions-with-bisect) · [Preview the Statistics tab](docs/images/statistics-dark.png)

## Settings

Search for `@ext:jcfurey.branchwise` in Settings. Set `branchwise.commitDetailsPosition` to
`bottom` to match the first screenshot, or `right` to keep the details beside the graph.

[All settings and defaults](docs/preferences.md#settings) · [Per-repository views](docs/preferences.md) · [Theme colours](docs/preferences.md#theme-colours)

## Display languages

Branchwise follows your editor’s display language. The graph, commands, settings and walkthrough
summaries are available in **20 locales** including English, Brazilian Portuguese, Simplified and
Traditional Chinese, Czech, Dutch, French, German, Hindi, Hungarian, Indonesian, Italian, Japanese,
Korean, Polish, Russian, Spanish, Turkish, Ukrainian and Vietnamese. The full walkthrough articles
and user guide are in English.

## Install

Use the command for your editor to install from a terminal.

- **VS Code** `code --install-extension jcfurey.branchwise`
- **VSCodium** `codium --install-extension jcfurey.branchwise`

For offline use, download the `.vsix` from [Open VSX](https://open-vsx.org/extension/jcfurey/branchwise)
and choose **Extensions → ⋯ → Install from VSIX…**.

### Upgrading from (neo) Git Graph

Uninstall `jcfurey.neo-git-graph` or `asispts.neo-git-graph` to avoid duplicate graph buttons.
On first use, Branchwise copies supported `neo-git-graph.` settings and keeps any values you
already set under `branchwise.`.

## Contributing

[Report a bug or request a feature](https://github.com/jcfurey/Branchwise/issues) · [Build and test Branchwise](CONTRIBUTING.md)

## Origins and license

Branchwise is released under the [Apache License 2.0](LICENSE). It began as a fork of
[asispts/neo-git-graph](https://github.com/asispts/neo-git-graph), which continued mhutchie’s
[Git Graph](https://github.com/mhutchie/vscode-git-graph) from its last MIT-licensed commit.
Branchwise includes no code from later Git Graph releases. All inherited code has since been
replaced. [Provenance](docs/provenance.md) documents the earlier MIT releases and notices.
Neither project is affiliated with or endorses Branchwise.
