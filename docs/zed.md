# The graph beside Zed

Zed's extensions cannot show a view of their own, so the same graph page can run in a browser
window next to it. This is a prototype: it is built from this repository, it is not part of the
released extension, and it only shows. Nothing you do in it changes a repository.

## Set up

You need Node.js 24, Git, and Zed's command-line tool, which **cli: install** in Zed's command
palette puts on your `PATH`. After the steps under [Set up](../CONTRIBUTING.md#set-up), build the
command and put it on your `PATH` too:

```sh
pnpm run compile:window
ln -s "$PWD/window/out/branchwise.js" ~/.local/bin/branchwise
```

On Windows, run `node <folder>\window\out\branchwise.js` instead of `branchwise`. Run
`pnpm run compile:window` again after updating the checkout.

## Use

```sh
branchwise                      # the repositories under the current folder
branchwise ~/code/project       # another folder
branchwise --show v1.2.0        # with the details of a commit, branch or tag open
```

`branchwise --help` lists the options. Each run opens a window in your default browser and stays
in the terminal until a minute after its last page closes; press Ctrl+C to stop it sooner.

Commits, branches and tags made elsewhere appear by themselves. Changed files are counted again
when the window gets the focus. Files and diffs open in Zed: a version that only Git has is
written to a read-only copy, which is removed after a day.

## Start it from Zed

Add these to `~/.config/zed/tasks.json` (**zed: open tasks**):

```json
[
  {
    "label": "Branchwise",
    "command": "branchwise",
    "args": ["$ZED_WORKTREE_ROOT"],
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "reveal": "never",
    "hide": "on_success"
  },
  {
    "label": "Show in Branchwise",
    "command": "branchwise",
    "args": ["$ZED_GIT_REPOSITORY_PATH", "--show", "$ZED_GIT_SHA"],
    "tags": ["git-command"],
    "use_new_terminal": true,
    "allow_concurrent_runs": true,
    "reveal": "never",
    "hide": "on_success"
  }
]
```

The first is in the **task: spawn** list. The second is in the menu that a right click on a commit
opens in Zed's own Git graph. If nothing opens, look at the task's terminal tab for the reason.

## What it lets through

- It listens on this computer only, on a port the system picks.
- The address it opens works once, for two minutes. The page then holds a key that every request
  needs, and that no other website can send.
- While the browser is being started, other users logged in to the same computer can see that
  address in the list of running programs. On a shared computer, use `--no-open` and paste it.
- It refuses every action that changes a repository, whatever the page asks for.
- What it remembers, such as hidden branches and column widths, is in
  `~/Library/Application Support/Branchwise` on macOS, `%LOCALAPPDATA%\Branchwise` on Windows and
  `~/.local/state/branchwise` on Linux.

## What it does not have

Settings, Go to, the walkthrough, and every action. The colours follow your system's light or dark
appearance, not your Zed theme.
