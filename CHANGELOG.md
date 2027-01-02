# Changelog

Branchwise was named (neo) Git Graph, `jcfurey.neo-git-graph`, through its 0.9.6 builds. Releases
0.6.0 and earlier are from [asispts/neo-git-graph](https://github.com/asispts/neo-git-graph);
see [its changelog](https://github.com/asispts/neo-git-graph/blob/v0.6.0/CHANGELOG.md) for them.
Branchwise's history up to 0.9.7, including how it replaced the code it inherited, is in
[jcfurey/neo-git-graph](https://github.com/jcfurey/neo-git-graph).

## [Unreleased]

### Changed

- Cancelling a Git operation, or anything newer that replaces it, now also stops the programs Git had started for it, such as SSH or a credential helper, and waits until they are gone. Until now only some operations did.
- Refreshing is faster in a repository with many branches, and so is the list of repositories when they have submodules.
- The contents of a stash open even while another Git operation is running in the repository.

## [0.21.0] - 2027-01-01

### Added

- The graph, commands, settings and walkthrough summaries now support Brazilian Portuguese, Czech, Dutch, French, German, Hindi, Hungarian, Indonesian, Italian, Japanese, Korean, Polish, Russian, Spanish, Turkish, Ukrainian and Vietnamese.

### Changed

- Refreshing is much faster. The history is read again only when a commit, branch or tag changed, saving a file no longer reads branches, stashes and conflict forecasts, and only the rows that changed are drawn again.
- The graph, the details and most actions answer sooner. Each Git command that had nothing to report used to be held back for 50 milliseconds, and many reads start fewer Git processes.
- The graph opens sooner for the first time in a window, above all in a workspace with many folders. The search for repositories starts Git only where there can be one.
- The Workspace pane starts reading submodules while Git is still checking their parent. Finding nested repositories and handling a build that deletes many files also take less time in large workspaces.
- The graph groups branch labels faster when many branches point to the same commit. A conflict forecast no longer redraws rows without a conflict mark, and the graph counts changed files without building the full list first.
- Moving over rows, selecting, scrolling and resizing columns no longer make the whole table work again in long histories.
- The details of a commit that moves many files open in about half the time. Commit details list 1,000 changed files and folders at a time, and **Statistics** and **Compare** 200 entries, with a button for the next ones.
- **Open All Changes** opens large commits much faster and no longer holds up other extensions.
- Splitting a commit and absorbing staged changes are much faster with many files or many later commits.
- The conflict forecast is remembered in large repositories too, is worked out once instead of twice while the Branches pane is open, and stops early when it is no longer needed.
- Branch focus, the preview on a branch label and **Find Equivalent Commit** answer much sooner in very long histories.
- **Push All** skips a branch whose upstream is a shared branch with another name, such as one started with `git checkout -b feature origin/main`, instead of publishing its commits to `main`.
- Hard Reset is refused while a merge is stopped, since Undo could not bring the merge back. Choose **Abort** in the status strip instead.
- The image comparison also opens `.avif` and `.jpe` files.
- The README names the oldest supported version of Git: 2.39, and 2.40 for the forecast of a rebase, cherry-pick or revert.

### Fixed

- Simplified and Traditional Chinese warnings now distinguish stashing changes from staging them, including before a hard reset or rebase.
- The graph no longer stays blank or unstyled after it was closed while loading for the first time, which left an empty copy of its files in VS Code's cache.
- Rebase, message edits, amending or squashing older commits, cherry-pick, revert, bisect and applying a stash stop before they overwrite or delete an ignored file, such as a `.env` that was once committed, and name it.
- Hard Reset, checkout, pull, fast-forward and merge no longer overwrite or delete files inside a submodule or another clone that stands in the way, nor files of yours in the folder of a submodule that is not initialized. With `submodule.recurse` set, Hard Reset stops rather than discard work in submodules. It also stops before it deletes a folder of yours that took the place of a tracked file, when all its files are in folders inside it, or a file of yours where a submodule goes.
- **Initialize Submodule** stops, and names the files, where it would replace files of yours in the submodule's folder, as Git does for a submodule that was removed from its folder before. **Update to Recorded Revision** stops where it would replace a file that Git ignores in the submodule.
- Hard Reset also keeps edits to files marked assume-unchanged, and Undo brings them back. It no longer fails when a file was added with intent to add.
- Hard Reset stops before replacing a file or symbolic link that took the place of a submodule, even when Git is set to leave submodules out of diffs.
- Undo of a mixed reset leaves sparse checkouts and files hidden from status as they were, instead of showing every file outside the checkout as deleted.
- Undo of a hard reset works while a submodule has changes or was moved, and restores staged text exactly even when `apply.whitespace` is set.
- An amend of an older commit that stopped on a conflict can be undone after **Continue** or **Abort**. Undo of an amend or absorb asks for its branch to be checked out first, so the folded-in changes are not lost.
- When Undo cannot run because of local changes, it advises stashing rather than committing, which would have ruled the Undo out. A hard reset that Git refused no longer hides the Undo of the action before it.
- **Undo Restore** works after the restored file was staged, and **Safety Net…** lists the lost commits of older actions even after a newer one lost hundreds.
- **Continue** after a conflict keeps the whole message of the commit, including lines that start with `#`, and never adds Git's own notes to it, whatever `commit.cleanup`, `commit.verbose` and `core.commentChar` say. The same goes for commits that a Squash or Fixup folds into when some commits of the rebase are skipped, and a commit without a message, or with one in which every line starts with `#`, no longer keeps the operation from finishing.
- An interactive rebase gives a combined commit exactly the message its box shows, including text typed before a commit became a Squash, and leaves out `squash! …` subjects as Git does. When setting a message fails, such as at signing, **Continue** tries again.
- A message typed for a rebase that was then aborted in a terminal is no longer used by **Continue** in a later rebase of the same branch. What such a rebase left behind no longer keeps a later one from going on when a full disk had cut it off.
- Skipping a reworded or combined commit during a rebase, or resolving it to nothing, no longer writes its message onto the commit before it.
- **Edit Message…** on an older commit works for a commit that changes nothing and leaves the later commits' messages exactly as they were. When a commit hook refuses the message, the branch stays where it was.
- A commit message, split or rebase plan is no longer lost when its action is refused. Open the same editor again to go on, as long as the branch has not changed.
- Messages typed in Branchwise stay readable when `i18n.commitEncoding` names an encoding other than UTF-8.
- **Arrange Fixup / Squash Commits** finds the commit of a fixup when its subject takes several lines, and of a fixup of a fixup. The fixup commits made by absorbing staged changes are signed when `commit.gpgSign` is set. Fixups and amends include a staged submodule that Git's settings leave out of diffs.
- The forecast for an interactive rebase, a cherry-pick or a revert also says when it would stop at a commit that has nothing left to change, such as one the branch already has. For a branch that holds merges, or shares no history with its target, the rebase forecast names the commit where Git really stops.
- A branch whose merge would stop without leaving a file in conflict, as when a folder was split in two, gets its conflict mark. The forecasts also work in a repository whose path contains a colon, or a semicolon on Windows.
- The conflict mark on a teammate's branch names the author of a commit made on github.com instead of GitHub.
- **Find Equivalent Commit** and the **applied** marks no longer confuse changes that differ only in the letters of a file that is not UTF-8. They recognize commits that move a submodule whatever the submodule settings are, and commits without changes are no longer marked.
- The **applied** marks and the rebase, cherry-pick and revert forecasts are updated after a fetch that fills in shallow history.
- A file history that follows renames no longer repeats commits on its later pages, and reaches the commits from before a rename.
- History searches and file histories show commit dates when `branchwise.dateType` says so, as the graph does, and open commit details follow a change of that setting at once.
- With recent versions of Git, a search for a commit ID, branch or tag together with a path no longer shows commits that did not change that path. The Git settings `log.follow` and `log.showRoot` no longer change file histories, searches and statistics.
- Typing `path:` during a line history searches the whole of the new file instead of the old line range.
- Before a branch's first commit, choosing **HEAD** in the reflog shows an empty list, and **Show Line's Commit in Graph** says that the line is not committed yet. Both showed an error from Git.
- With Git 2.39, the details of a signed commit say why its signature can't be checked instead of showing an internal error from Git.
- When VS Code was started as Git's editor, as `code --wait` can be, Branchwise no longer uses that commit's index, repository, author and date for everything it does afterwards.
- **Clean Up Merged Branches** and **Fast-forward Branches** leave alone a branch that a rebase or bisect stopped in another worktree returns to, and a branch that is a symbolic ref to another one.
- **Fetch All**, **Pull All**, **Push All** and **Workspace Fetch & Update** handle the worktrees of one repository one after another, so that they no longer fail over a locked ref.
- Untracked files no longer stop a pull, **Pull All** or the fast-forward of the checked-out branch, unless one is in the way of an incoming file.
- In a shallow or single-branch clone, pushing a new branch with its upstream no longer reports a failure after the push succeeded, and checking out a remote branch no longer stops with the files already switched.
- A tag's message keeps lines that start with `#`, and a lightweight tag can be made while `tag.gpgSign` is set.
- Saving a stash says so when there was nothing to stash, instead of reporting success.
- A branch that another worktree has checked out no longer offers **Check Out Branch** or **Delete Local Branch…**, which Git always refuses.
- **Stop Git** is offered while a pull fetches and while a submodule is initialized or updated. A submodule whose first clone or checkout was stopped can be initialized again. **Git Activity** offers it for operations whose dialog was hidden and for **Fetch All** and **Push All**, so a server that never answers no longer keeps a repository locked. Cancelling a search, or closing the window, also stops the Git commands still running for it.
- The graph refreshes when another worktree switches branches or commits, when a commit is made inside a submodule, and in repositories that keep their refs in a reftable. A file saved right after an action is no longer missing from the uncommitted changes.
- A repository opened while an action was still running in it shows the result when the action ends.
- A stopped cherry-pick or revert of a single commit is noticed in repositories that keep refs in a reftable, and one stopped on a branch without commits no longer keeps the repository state from loading.
- A submodule is no longer shown as another worktree of itself that opens its folder inside `.git/modules`.
- A tag that points to another tag leads to its commit in Go to, the Branches pane, the commit details and the history search. Go to also shows subjects stored in another encoding correctly.
- Hiding a remote's default branch by pattern hides its commits too, even when the remote's `HEAD` points to it. The **Uncommitted changes** row counts a staged copy once.
- Links to GitHub and GitLab work for remotes written with a `url.<base>.insteadOf` shorthand, and for those that use a host's SSH-only name, such as `ssh.github.com` or `altssh.gitlab.com`.
- Images open as pictures from **All Files**, **Uncommitted changes**, **Compare** and the restore preview instead of showing an error, as do videos, sounds and PDF files. **Open Text Diff** shows an SVG's source again. An image kept in Git LFS shows when its file is on this computer; otherwise the comparison says that it has not been downloaded.
- A changed submodule shows the commits it moved between instead of an empty diff. In **Open All Changes**, a binary file shows its size and Git object instead of unreadable text, and the tab keeps its files when VS Code restores it after a restart.
- **All Files** no longer downloads every file of the commit, one at a time, in a partial clone.
- The Graph column is as wide as its lanes need, up to 240 pixels, instead of cutting them off until you resized the columns. In a narrow window, a widened Graph column no longer squeezes the message to nothing or makes the page scroll sideways.
- With docked details, the overview strip fits the graph again when the status strip, a banner, the search row or the size of the details changes.
- Resizing a column keeps the widths of the columns left out for lack of room, and turning on the Changes column makes room for it at once.
- Relative dates, such as "5 minutes ago", stay current while the graph is open.
- The checked-out, hovered and selected commits are no longer paler than the others in Light+ and several other themes.
- **Jump to HEAD** and **Show in Graph** go to the commit when they are used from another tab, and the graph keeps its scroll position when you switch repositories on another tab or before the commits have loaded.
- Moving the graph to another window or reloading it shows the same repository again instead of the first one.
- Reopening the graph picks up repositories added or removed while it was closed. A late scan can no longer hide a newly added repository, and a File History request from the closed tab stays closed.
- **Go to** no longer takes keyboard focus back after you click or type elsewhere.
- Commit details finish loading when the graph's tab is hidden and shown again meanwhile, and the **Statistics** tab finishes reading a long history while files keep changing.
- Rows in the Workspace pane, Statistics and the review dialogs stay in place while they refresh, so a click no longer lands on the wrong one. **Next**, **Previous** and the buttons that wait for a refresh keep the keyboard focus.
- A merge with many conflicts no longer pushes the graph off the screen. The conflicted files scroll in a box of their own.
- Keys that confirm or dismiss an input method's suggestions, as when typing Chinese, no longer pick a branch, close a dialog or the commit details, or leave the search box.
- Ctrl/Cmd+Shift+F and similar VS Code shortcuts no longer also open the graph's search and switch to the Graph tab.
- Opening a link no longer reports a failure when VS Code's question about the site is answered after more than 30 seconds.

## [0.20.2] - 2026-12-14

### Changed

- Install Branchwise directly from the VS Code Marketplace or Open VSX with the same extension ID, `jcfurey.branchwise`.
- **Push All** and **Pull All** review branch tips and counts together. Only a single-branch preview loads commit histories.
- Wide graphs use less memory by drawing a straight line across several rows in one segment.

### Fixed

- Checkout, pull, fast-forward and merge protect ignored files when a tracked file is about to take their place.
- Hard Reset protects untracked files when the file system ignores a difference in case.
- Undo protects ignored files that a reset or its saved changes would overwrite. A reset on a detached HEAD can be undone only in its original worktree.
- A stopped merge can be continued and undone after deleting an unrelated tag.
- Undo leaves later commits and recreated branches or tags alone. After a partial cleanup or fast-forward it restores only the branches the action changed.
- Restoring a deleted branch preserves any settings added since, including empty values.
- Switching repositories immediately shows the right history filter and keeps text typed as soon as the new graph appears.
- A fetch that fills in shallow history updates conflict forecasts and line counts. Forecasts also reflect changes to local merge settings and stay separate between clones.
- Pull and push use the upstream branch's name on the remote even when a custom fetch rule gives the local copy a different name. A change of upstream after a workspace preview requires a new review.

## [0.20.1] - 2026-11-18

### Fixed

- Hard Reset protects untracked files inside a directory that replaced a tracked file.
- Remote branch deletion shows the fetched commit for the selected destination and refuses if that commit changes before deletion.
- A stopped merge or rebase can be continued and undone after another linked worktree records an action. Concurrent actions in linked worktrees keep both Safety Net entries.
- Commit editing and other branch operations recognize the checked-out branch when a tag shares its name.
- Links to self-hosted GitLab keep the scheme and port of an HTTP or HTTPS remote.
- **Show Line’s Commit in Graph** follows the cursor when several lines are selected.

## [0.20.0] - 2026-11-10

### Changed

- The menus are put in order. See [the Branches pane](docs/git-actions.md#branches-pane).
  - A branch's menu lists what is done most first: after **Focus This Branch** and **Compare with…** come **Check Out Branch**, **Merge into Current Branch…** and **Move Current Branch onto This (Rebase)…**, then the entries for the branch itself, with **Delete Local Branch…** last. **Check Out Branch** was sixth. The checked-out branch starts its actions with **Pull Branch…** and **Push Branch…**, and a tag's menu puts **Push Tag to Remote…** before the two deletions.
  - A commit's menu separates rewriting, looking, bisecting and copying with dividers, where one group of up to thirteen entries stood.
  - **Fold staged changes into this commit (fixup)…** is now **Create Fixup Commit for This Commit…**, so that it no longer reads as a second **Add Staged Changes to This Commit…**, and like that entry it shows only while changes are staged.
  - Every entry is in title case: **Focus This Branch**, **Edit Commits After This (Interactive Rebase)…**, **Move Current Branch onto This (Rebase)…**, **Recover Lost Commits (Reflog)** and **Learn More**.
  - In **Settings & Tools**, every entry that opens a dialog ends in an ellipsis, such as **Stashes…** and **Keyboard Shortcuts…**, and one that acts or goes somewhere at once has none. Three of fifteen had one. The entries for help stand in a group of their own, and **File History…** sits beside **Go to Branch, Tag or Commit…**.
- In a narrow graph, such as an editor split in two or one with details docked beside it, the columns give way so that the commit message stays readable: **ID** is left out first, then **Author**, then **Date**, while **Message** has under 200 pixels, and they return once there is room. Your choice of columns and their widths are untouched. See [row height and columns](docs/git-actions.md#row-height-and-columns).
- The Branches and Workspace panes stay beside the graph down to a width of 640 pixels instead of 768, where they used to move above it and take half the height of half a window.
- A run of rows on one branch names its nearest branch once, at the top, instead of repeating "on main" on every row; the name returns wherever rows of another branch come between. See [the Branches pane](docs/git-actions.md#branches-pane).
- A refresh that changes nothing redraws nothing. Every file saved in the work tree refreshes the graph, and each refresh used to lay out and draw every row again, however many were loaded.
- A list that fits on one page no longer shows disabled **Previous** and **Next** buttons, and an empty side of a comparison says **None**. **Clean Up Merged Branches** names the branch it checks against instead of a bare 40-character ID.
- A graph behind another editor tab no longer reads the repository again each time a file is saved. It was told of every change while hidden, and each time ran its whole round of Git processes; it now catches up when it is shown, as it already did.
- The repository state, which is read again after every change to the work tree, takes fewer Git processes: one for the addresses of every remote instead of two for each, and a status that no longer lists untracked files, which is what took long in a large work tree.
- Changes to files that Git ignores, such as build output or a dependencies folder, no longer refresh the graph: nothing it shows depends on them. Up to 100 changed files are checked with one `git check-ignore`; with more, the graph refreshes as before. See [keeping up with the repository](docs/git-actions.md#keeping-up-with-the-repository).
- When a repository appears or goes, as after a clone, the workspace is scanned once for everything that changed meanwhile, and the repositories opened from Source Control or File History are searched again only where the change is. Each of them used to be searched again every time, which with dozens of them took seconds.
- The conflict forecast starts one Git process fewer for every branch it tries, and **Go to Branch, Tag or Commit…** no longer hands every branch and tag to VS Code again with each key pressed, which made typing lag in a repository with thousands of them.
- The status strip offers **Pull Branch…** while the checked-out branch's upstream has commits to pull, and **Push Branch…** while the branch has commits to push or no upstream yet, beside the counts that call for them. See [remotes and tracking](docs/git-actions.md#remotes-and-tracking).
- Page Up and Page Down move through the commits a screenful at a time and turn the page with the keyboard, so no row is passed unseen; Shift extends the selection. They used to scroll the page and leave the focused row behind.
- A copy from a menu or with Y shows **Copied** for two seconds. Only a screen reader was told before.
- The details of the uncommitted changes offer **Open Source Control**, where the changes are committed.
- **Fetch All**, **Pull All** and **Push All** no longer read the graph shown again for every repository of the workspace, only when the action ran in the repository shown, one inside it or one around it.
- A commit message that lists thousands of issue references, as a release commit can, opens at once. Each rule for links and styles searched the rest of the message again after every reference, which took seconds, and again on every refresh while the details were open.

### Fixed

- The list of conflicted files, shown when a merge, rebase, cherry-pick or revert stops, is headed **Conflicted Files** again instead of the placeholder "{0} conflicted files".
- Opening the details of a merge commit no longer widens the graph past the window, which made the whole page scroll sideways.
- The Reflog tab fits the window: long branch names and commit IDs in its descriptions break, so **Show in Graph** is no longer pushed out of sight.
- **Keyboard Shortcuts** opens at its top instead of scrolled to its end, **Edit Message…** opens with the keyboard in the message, and the Legend no longer leaves the keyboard behind the dialog.
- **Jump to HEAD** no longer stands out on the Reflog and Statistics tabs, where there is no graph for HEAD to be out of sight in.
- A selection no longer outlives its commits: after squashing or rebasing selected commits, the selection bar is gone instead of offering to cherry-pick their old IDs.
- Details opened on a search or File History result stay open through a refresh; they used to close whenever a file was saved.
- Switching to the Reflog or Statistics tab and back returns the graph to where it was scrolled, and no longer saves the other tab's position as the graph's.
- Showing the history at a commit that is already shown no longer makes the next refresh jump to the top.
- The search row no longer carries a chosen saved filter over to another repository, where **Delete** removed that repository's filter of the same name.
- A repository state that fails to load once no longer empties the Branches pane to an endless spinner: what was loaded stays, and the message from Git is shown with a way to retry.
- Counts of one are in the singular: "1 changed file", "1 stash", "1 other branch ahead", **Fast-forward 1 Branch**, **Fetch 1 Repository** and so on.
- The conflict mark on a branch label, its row's summary and the list of teammates' branches name the checked-out branch from the start. They said "HEAD" until the repository state had been read, which can be after the graph is drawn.
- A hard reset no longer writes over untracked files. Where the target commit has a file and an untracked one, ignored or not, stands in its place, Git replaced it without a word, and nothing could bring it back; the reset is now refused and names the files. See [Undo and the Safety Net](docs/git-actions.md#undo-and-the-safety-net).
- A hard reset works again while the index holds conflicts, as after a stash pop that conflicted, where nothing is in progress to abort. It was refused because the backup could not be written; the files are now kept as they are, and Undo brings them back.
- Undo can no longer rewind a branch past newer commits. A rebase, merge or pick that stopped in Branchwise and was ended in a terminal left its record waiting, and the next operation of the same kind ended from the status strip completed it; its Undo then moved the branch back to before everything done in between.
- An action refused because another operation is stopped no longer takes that operation's place in the Safety Net, which left the real one without an Undo.
- Undo of a merge, rebase, pick or hard reset no longer unstages what is staged: it is refused until the staged changes are committed or unstaged, as Undo of a mixed reset already was.
- In the interactive rebase editor, a reworded message keeps its lines that start with `#`. Git dropped them as comments, so a subject such as "#123 Fix the parser" vanished, and a message of nothing else stopped the rebase. A combined message left as offered keeps such lines too.
- A rebase no longer moves other branches when `rebase.updateRefs` is set, a move the Safety Net did not record and Undo could not reverse. The interactive rebase also runs on Git older than 2.38, which refused an option it was given.
- Deleting a remote branch no longer deletes commits that were never fetched: the branch goes only as it was last fetched, and otherwise stays until you fetch.
- A worktree with a detached `HEAD` at commits that no branch or tag has is no longer removed, which left them out of reach with no reflog to find them by.
- **Update to Recorded Revision** is refused while a submodule's detached `HEAD` holds commits made there that no branch has, instead of checking out away from them.
- **Cherry-pick Selected** and **Revert Selected** check the mainline parent against every selected commit first. A parent that only the merges have used to stop the batch half way, with some commits applied.
- **Split Commit…** keeps the author's name when it is not UTF-8, as in commits that declare another encoding; its letters outside ASCII were replaced by the replacement character in every commit the split made.
- **Restore File Contents** also refuses to run over unsaved edits when the editor reached the file through a symbolic link, or under a name in another case.
- Reverting a commit whose changes are already gone says so, instead of reporting a revert that made no commit.
- **Absorb Staged Changes…** names a commit by its ID in a fixup when another commit has the same subject, so that autosquash cannot fold the fixup into the wrong one.
- The Branches pane, the status strip and Undo work with Git older than 2.36, such as the 2.34 of Ubuntu 22.04. Listing the worktrees used an option that came with 2.36, and with it the whole repository state failed to read.
- Git settings given in the environment count for every command, as they do in a terminal: a configuration file named by `GIT_CONFIG_GLOBAL`, or `safe.directory` set through `GIT_CONFIG_COUNT`, as containers do. Most reads ignored them, so the graph could refuse a repository that a push accepted.
- The conflict forecast no longer leaves objects in the repository. Each merge it tried wrote a tree, and the files it merged, after every refresh. See [the conflict forecast](docs/git-actions.md#conflict-forecast).
- **Clone Repository…**, **Initialize Repository…** and **Open Folder…** on the page shown without a repository no longer report "The extension did not answer in time" after thirty seconds, while the clone was still running.
- A search for a commit ID together with another filter shows that commit or nothing. It showed the nearest older commit that met the filter. A path filter also holds for commits found by branch or tag name.
- The Reflog tab reads the reflog of `HEAD` or a branch in a repository that has a file of the same name.
- A linked worktree no longer reads as never fetched when the fetch ran in another worktree.
- The Statistics tab counts lines for contributors whose commits carry no email address.
- A Git process that ends before reading what it was sent no longer raises an error outside any request.
- A repository that takes long to read is shown even while its files keep changing, as during a build or a long rebase in a terminal. Each change started the reads over, at least every two seconds, so reads that took longer never finished. The next refresh now waits for the page to finish reading, for up to 20 seconds.
- A graph closed and opened again while an action was running shows the action's result once it ends. The answer went to the panel that was gone, so the new one kept showing the repository as it was before.
- A file shown as it was at a commit, alone or as a side of a comparison, is read in the encoding VS Code reads that file in: `files.encoding`, for the folder and the language, or the guess of `files.autoGuessEncoding`. It was always read as UTF-8, so a file in another encoding showed replacement characters, and against the working file every line with a letter outside ASCII read as changed.
- A partial clone made without file contents, as with `git clone --filter=blob:none`, no longer downloads them for what the graph reads on its own: the changed-line counts, the conflict forecast and the **applied** marks are left out there, where each used to make Git fetch file after file. See [the conflict forecast](docs/git-actions.md#conflict-forecast).
- **Text added or removed** finds text, and **Show History of Selected Lines** follows a file, whose text or name contains the name of certain Git options, such as `--template` or `--upload-pack`. Both were refused as an unsafe operation before Git saw them.
- The details of a commit whose author line carries no date, as some converted histories have, open while `branchwise.dateType` is **Author Date**.
- **Open Branch on GitHub** or **GitLab**, **Create Pull Request…** and **Create Merge Request…** open the page of the right branch when its name holds a `+` or an `&`. VS Code took the address apart and put it together without the escaping, so the host read another branch name, or a stray parameter.
- The graph's tab takes the icon chosen with `branchwise.tabIconColourTheme` as soon as the setting changes, instead of the next time the graph is opened.
- The repository picker and the Workspace pane follow a repository that comes or goes with its folder. One whose folder was deleted, renamed or moved away stayed listed until VS Code was restarted, and one moved into the workspace, or on Linux cloned into it, never appeared. The Workspace pane also lists a new repository as soon as the picker does, instead of at the next refresh.
- **Show Line's Commit in Graph** and **Show History of Selected Lines**, in an editor showing a staged or stashed version of a file, say that this version is in no commit, instead of that the file "is not in a Git repository".
- **Edit Message…**, **Split Commit…** and the interactive rebase editor ask **Discard your changes?** before Escape, a click beside the dialog or **Close** throws away a message being written or a plan being arranged. See [editing one commit in place](docs/git-actions.md#editing-one-commit-in-place).
- A plan that is refused, as an interactive rebase over merge commits is, shows its reason under the name of the action, instead of under "Unable to load repository details".
- The Worktrees dialog no longer offers **Open in New Window** for the worktree the graph shows, which opened a second window on the same folder.

## [0.10.0] - 2026-10-09

### Added

- Day boundaries in the graph: a faint line above the first commit of each day, in your local time zone and by the date type you chose, and, once you scroll down, a small label under the column headings naming the day of the topmost commit. The new `branchwise.dateSeparators` setting turns both off. See [days in the graph](docs/git-actions.md#days-in-the-graph).
- Commit cards and change counts: resting the pointer on a commit's message, or the keyboard on its row, for about 0.6 seconds shows a card with the whole subject, the start of the message body, the author and email, the full date, the short and full ID, and the lines and files the commit changed. It never takes focus or clicks, flips above or to the left near the window's edges, and goes on scrolling, any key or a menu or dialog opening; `branchwise.commitHoverCards` turns it off. The new `branchwise.showChangesColumn` setting, off by default, adds a **Changes** column showing **+12 −3** in the theme's added and deleted colours, with the file count in its tooltip. Counts are read for the rows in sight as you scroll, count a merge against its first parent as the commit details do, and are kept for the session. See [commit cards and change counts](docs/git-actions.md#commit-cards-and-change-counts).
- An overview strip along the right edge of the graph that marks, across the whole loaded history, HEAD, branch tips and tags, the selection, the open commit and unpushed commits, each with its own shape, place and theme colour, with a band for the rows on screen. Click or drag on it to scroll there. It shows only when the history is longer than the window, and `branchwise.overviewMarkers` turns it off. See [overview strip](docs/git-actions.md#overview-strip).
- Preview a branch's history by resting the pointer on its label in the graph, or on its row in the Branches pane: its commits are highlighted as branch focus would, more lightly, until the pointer moves away, Escape, a scroll or a click. It shows over an active focus and gives it back unchanged, and never changes the selection, the scroll position or the keyboard focus. Tags preview the history they mark. Commits without a branch label of their own also name the nearest branch that contains them in faint text, such as "on main", worked out from the loaded rows without asking Git. The new `branchwise.branchHoverPreview` and `branchwise.showNearestBranch` settings turn each off. See [the Branches pane](docs/git-actions.md#branches-pane).
- Mark commits the checked-out branch already has under another ID: while a branch is focused or the graph is filtered to it, its commits whose patch is already on the checked-out branch, as after a cherry-pick or a rebase, show a muted **applied**. Its tooltip names the checked-out branch's commit, as in "Already in main as 1a2b3c4d: Fix the parser", and clicking it selects that commit. Git compares patch IDs with `git log --cherry-mark` for that branch alone, skipping one with more than 2,000 commits the checked-out branch lacks, and nothing in the repository changes. **Find Equivalent Commit** in the commit menu looks for one commit's copy with `git patch-id --stable`. The new `branchwise.markAppliedCommits` setting turns the marks off. See [commits the checked-out branch already has](docs/git-actions.md#commits-the-checked-out-branch-already-has).
- Worktrees in the graph: the branch label of a branch checked out in another worktree carries a small folder badge, and a worktree on a detached HEAD gets a label of its own, such as **worktree: ../feature-x**. The tooltip names the worktree's folder, its branch or detached HEAD, and whether it is locked or missing. A dot marks a worktree with uncommitted changes, found by a quick status check of up to 20 worktrees, at most 3 seconds each, that changes nothing on disk. Right-click for **Open Worktree in New Window** and **Reveal in File Explorer** (**Reveal in Finder** on macOS, **Open Containing Folder** on Linux). The new `branchwise.showWorktrees` setting turns the marks off. See [worktrees in the graph](docs/git-actions.md#worktrees-in-the-graph).
- Row density and column choice: the new `branchwise.rowDensity` setting makes the graph's rows `compact` (20 pixels), `default` (24) or `comfortable` (30), and the open graph is redrawn at once. Right-click the column headings, or use **Settings & Tools → Columns…**, to hide **Date**, **Author** or **ID**; **Message** takes their room, and each repository remembers its choice. See [row height and columns](docs/git-actions.md#row-height-and-columns).
- Dock commit details in a pane below or to the right of the graph, with the new `branchwise.commitDetailsPosition` setting (`inline`, the default, keeps them under the row). The graph scrolls on its own beside the pane, the pane stays open while you choose other commits, and Escape or its close button closes it. Drag the bar between the graph and the pane, or use its arrow keys, Home and End, to resize the pane; a double click restores its size. See [where the details open](docs/git-actions.md#where-the-details-open).
- Drag and drop in the graph and the Branches pane: drop a commit row on the checked-out branch's label to cherry-pick it, or drop a local branch on another branch to merge it into the checked-out branch or to rebase the checked-out branch onto it. Every drop opens the same confirmation as the matching menu entry, so nothing changes until you confirm; a branch that cannot take the drop says which branch to check out first, and Escape cancels. Every action stays in the menus, and `branchwise.dragAndDrop` turns dragging off. See [drag and drop](docs/git-actions.md#drag-and-drop).
- A **Legend** in **Settings & Tools** that explains every symbol of the graph, each drawn by the graph's own components: dots and rings, push marks, the conflict mark, labels, dimmed history and the strips above the graph. See [getting started](docs/git-actions.md#getting-started).
- **Clone Repository…** and **Open Folder…** beside **Initialize Repository** when the workspace has no Git repository.
- Buttons that widen a search that found nothing: **Search all branches**, **Clear filters (N)**, **Turn off regular expressions** and **Search changes instead**, each shown when it applies. See [search](docs/git-actions.md#search-file-history-and-comparison).
- Forecast conflicts with teammates' work: remote branches with commits in the last 30 days that would not merge cleanly into the checked-out branch get the same red mark as local ones, in the graph and the Branches pane, and the tooltip says whose last commit it is and when. A line above the graph counts them and opens a list that focuses the chosen branch. The checked-out branch's upstream, `<remote>/HEAD` and hidden remotes and branches are left out. The new `branchwise.conflictForecast` setting chooses `localAndRemote` (the default), `local` or `off`. See [teammates' branches](docs/git-actions.md#teammates-branches).
- Commit signatures: a small key marks each signed commit in the graph, which Branchwise finds by reading the commits, without checking anything. Opening a commit's details checks its OpenPGP, X.509 or SSH signature as your Git configuration says, and shows **Good signature by** the signer with the key and trust level; a key that is not trusted; a bad, expired or revoked signature; or why the signature can't be checked, such as a missing key, gpg not installed, no `gpg.ssh.allowedSignersFile`, or a check stopped after 10 seconds. The new `branchwise.showSignatures` setting leaves the keys out of the graph. See [commit signatures](docs/git-actions.md#commit-signatures).
- Single-key actions on the focused commit row: C check out, B create branch, T create tag, P cherry-pick (the whole selection when several commits are selected), V revert, R rebase onto the branch on the row, I interactive rebase, M merge, X reset, E edit message, Y and Shift+Y copy the short and full ID, O open on GitHub or GitLab, and D open or close the details. Each opens the same dialog or confirmation as its menu entry, and menus show the keys beside their entries. `?`, or **Settings & Tools → Keyboard Shortcuts**, lists every shortcut. Turn the single keys off with `branchwise.singleKeyShortcuts`. See [keyboard navigation](docs/git-actions.md#keyboard-navigation-and-activity).
- Pin local branches to the top of the Branches pane, and list local branches by their latest commit instead of by name. Both choices are remembered per repository.
- Flag local branches in the Branches pane that are already merged into the checked-out branch, whose upstream is gone, that have had no commits for 90 days, or that would conflict if merged. Ahead and behind counts turn amber when a branch has diverged from its upstream.
- Fast-forward every local branch that is only behind its upstream in one step, from **Settings & Tools → Fast-forward Branches**, without checking any of them out. The review lists the branches that stay and why: diverged, checked out in another worktree, or checked out here with uncommitted changes.
- **Go to Branch, Tag or Commit…** (Ctrl+Alt+G, or Cmd+Alt+G on macOS, while the graph has focus; also in the Command Palette and **Settings & Tools**) picks a local branch, remote branch, tag or typed commit ID and selects its commit in the graph, opening the history at a commit the graph has not loaded. See [search](docs/git-actions.md#search-file-history-and-comparison).
- **Show Line's Commit in Graph** and **Show History of Selected Lines**, in the editor's context menu and the Command Palette. The first selects the commit that last changed the cursor's line in the graph, with its details open, counting lines in the editor's unsaved text; a line that is not committed yet offers its uncommitted changes. The second lists the commits that changed the selected lines (`git log -L`), across renames and up to 200 of them, where search results appear, and each one's menu shows how it changed those lines. See [search](docs/git-actions.md#search-file-history-and-comparison).
- **Open Commit on GitHub** or **GitLab** in the commit menu, **Open Tag on …** in the tag menu, and **Open Branch on …** for a local branch whose upstream is on one of those hosts, including self-hosted GitLab. See [commit details](docs/git-actions.md#commit-details).
- Search inside changes: **Text added or removed** under **Filters**, or `changes:` (alias `diff:`) in the search box, finds the commits that add or remove a string (`git log -S`), or with **Regular expressions** the commits that add or remove matching lines (`git log -G`). It combines with the other fields, such as `path:`, and pages through the matches 100 at a time. See [search](docs/git-actions.md#search-file-history-and-comparison).
- Forecast merge conflicts: a local branch that would not merge cleanly into the checked-out branch shows a red mark with the number of conflicted files on its label, and its tooltip names them. Git tries each merge in memory with `git merge-tree`, leaving the work tree, the index and the refs untouched; it needs Git 2.38 or later. See [conflict forecast](docs/git-actions.md#conflict-forecast).
- Forecast rebases, cherry-picks and reverts: their confirmations, the interactive rebase editor and the editors for selected commits name the commit where the operation would stop with conflicts, and its conflicted files, or say that it replays cleanly. The editors mark that commit and check again after a reorder. Git replays the commits in memory, writing nothing to the repository; it needs Git 2.40 or later. See [rebase, cherry-pick and revert forecast](docs/git-actions.md#rebase-cherry-pick-and-revert-forecast).
- Squash selected commits: with consecutive commits of the current branch selected in the graph, **Squash N Commits…** in the selection bar opens the interactive rebase editor with the oldest commit as Pick and the rest as Squash, ready to review before starting. When the selection cannot be squashed, such as commits from another branch, a gap, a merge or the repository's first commit, the button is disabled and its tooltip says why. See [rebasing](docs/git-actions.md#rebasing).
- Edit a commit of the checked-out branch in place. **Edit Message…**, in the commit menu and the commit details, rewrites one commit's message: `HEAD` is amended with only the message, and an older commit is reworded by an interactive rebase that keeps every commit's files. **Add Staged Changes to This Commit…** commits the staged changes as a `fixup!` commit and folds it in with an autosquash rebase straight away, after a confirmation that lists the staged files and the later commits it rewrites. Both warn when the commit is already on a remote, and refuse merges in the way, the first commit (unless it is `HEAD`) and a branch that moved after the dialog opened. See [editing one commit in place](docs/git-actions.md#editing-one-commit-in-place).
- Absorb staged changes into the commits they fix: **Absorb Staged Changes…**, beside the staged files in the uncommitted changes' details, gives each staged hunk to the unpushed commit of the branch that last changed its lines and commits one `fixup!` commit per commit, leaving unstaged changes alone. A preview first lists which hunks go where and which stay staged and why; **Create and Squash Now** then opens the interactive rebase editor with the fixups arranged. See [absorbing staged changes](docs/git-actions.md#absorbing-staged-changes-into-the-commits-they-fix).
- Undo destructive actions. Before a reset, rebase, interactive rebase, message edit, amend, merge, cherry-pick, revert, fast-forward, branch or tag deletion, branch rename, stash drop or force push, Branchwise records the refs it changes and keeps their old commits under `refs/branchwise/backup/`, which the graph leaves out. A notification and **Settings & Tools** then offer **Undo**, which puts the refs back only if nothing has moved them since, uses `git reset --keep` for the checked-out branch, and brings back a hard reset's discarded changes. **Settings & Tools → Safety Net…** lists the recorded actions, with **Restore** and the commits each left without a branch. See [undo and the Safety Net](docs/git-actions.md#undo-and-the-safety-net).
- Hide branches by name pattern, such as `dependabot/*` or `renovate/*`: **Settings & Tools → Hidden Branches…**, or **Hide Branches Like This…** on a branch's menu, takes one glob per line and previews how many branches each one hides. Matching local and remote branches leave the graph, the branch picker and history searches, along with commits only they reach; they stay listed but dimmed in the Branches pane, and a line above the graph counts them, with a way to show them all again. The checked-out branch and the selected branch always stay shown. Patterns are saved per repository. See [hiding branches by name](docs/git-actions.md#hiding-branches-by-name).
- See what needs attention across the workspace: the Workspace pane totals the repositories that are conflicted or mid-operation, behind, unpushed or changed, and each total filters the tree. Rows show badges for an operation in progress, conflicted files, an unpublished branch, other branches ahead, stashes and a fetch older than a day, and **Needs attention first** sorts the most urgent repositories to the top. **Fetch All**, **Pull All** (fast-forward only) and **Push All** (branches with an upstream only) list what each repository will do, and skip with a reason anything unsafe, before they run. See [workspace status](docs/git-actions.md#workspace-status).
- Edit the message of a squashed commit before starting the rebase. In the interactive rebase editor, including the one **Squash N Commits…** opens, each group that Squash combines gets a message box filled with the messages Git would keep, without its comment lines and Fixup messages. An edited message is kept as typed, including lines that start with `#`; one left alone is combined by Git as before. See [rebasing](docs/git-actions.md#rebasing).
- **Split Commit…**, in the commit menu and the commit details, breaks a commit of the checked-out branch into two or more, by file or by hunk, each with its own message and the original author and date. The parts are built without touching the working tree or the index and must add up to the original commit exactly; the later commits keep their files and are made again on top, so no rebase runs. See [editing one commit in place](docs/git-actions.md#editing-one-commit-in-place).
- Theme colours for the graph: `branchwise.graphLane1` to `branchwise.graphLane12`, `branchwise.unpushed` and `branchwise.conflict`, which colour themes and `workbench.colorCustomizations` can set. The lanes use them while `branchwise.graphColours` is not set, and every default is the colour used before, so nothing changes until a theme sets one. See [theme colours](docs/preferences.md#theme-colours).
- Commit details name the branches that contain the commit, the first tag released with it (**First released in v1.2.0**, **also in N later tags**) and the tag before it (**Follows v1.1.0**), as chips: click a branch to focus it, or a tag to select its commit. Hidden remotes and hidden branches are left out. They load separately after the details show, so a repository with thousands of refs never holds the details up, and closing the details stops the lookup. See [commit details](docs/git-actions.md#commit-details).
- **Open All Changes** opens every file a commit changes in one VS Code multi-file diff editor, from the top of the commit details' file list or the commit menu, and every file of a comparison from the **Compare** results. Each file shows the same two sides as its own diff, including added, deleted and renamed files. See [commit details](docs/git-actions.md#commit-details).
- **Create Pull Request…** (GitHub) or **Create Merge Request…** (GitLab, including self-hosted) in the menu of a local branch that tracks a branch on the host, and of a remote branch, opens the host's page for proposing the branch against the remote's default branch. A local branch without an upstream offers **Push and Create Pull Request…** instead: it opens the push dialog with **Set as upstream branch** ticked and opens the page once the push succeeds. See [commit details](docs/git-actions.md#commit-details).
- Browse every file of a commit: the header of the commit details' file list switches between **Changed Files** and **All Files**, which lists the commit's whole tree with lazily opened folders, a path filter, the changed files' status letters, and marks for symbolic links and submodules. Click a file to open it read-only as it was at the commit; its menu also opens the current version, copies its path or shows its history. See [commit details](docs/git-actions.md#commit-details).
- Changed images open as an image comparison rather than a text diff of their bytes: the two versions side by side with their sizes, with **Swipe** and **Onion Skin** views. Images over 20 MB are not loaded, and SVGs are only ever shown as pictures, so their scripts cannot run. See [commit details](docs/git-actions.md#commit-details).
- Custom issue links: the `branchwise.issueLinks` setting links references such as Jira or Linear issue keys in commit messages, from a regular expression and an `http:` or `https:` address with `$0` for the match and `$1`… for its groups, beside the built-in GitHub and GitLab links. Invalid entries are skipped with one warning in the output channel, and the patterns run in a worker that is stopped after a quarter of a second, so a pattern that backtracks badly cannot freeze the graph. See [custom issue links](docs/preferences.md#custom-issue-links).

### Changed

- Never use colour as the only sign: changed files in a commit's details end with their status letter (A, M, D, R…), named in full for tooltips and screen readers; merges and the uncommitted changes have their own dot shapes in the graph; each commit row reads to a screen reader as one summary of its subject, author, age, merge, push and conflict state, and labels; and high contrast themes and forced colours outline selection and keep the graph's marks visible.
- Show screenshots of the graph, branch focus and the Statistics tab in the README, and add search keywords such as `git log`, `git history`, `reflog` and `visualization`. `pnpm run screenshots` regenerates the images from a demo repository (see [testing](docs/testing.md)).
- Show grey placeholder rows, with a quiet shimmer that stops for reduced motion, instead of a spinner while a repository's graph first loads.
- Run the webview on Preact 11.

### Fixed

- Choosing a repository in the Workspace pane no longer empties the pane until every repository's status has been read again; the listing stays while it refreshes, and the pane reads up to eight repositories at once instead of four at a time.
- The Workspace pane no longer starts its listing over each time the repository changes. With many repositories, a slow disk or Git that starts slowly, as on Windows, a listing could take longer than the gap between changes and never finish, so the pane kept showing old states. The listing under way now finishes and shows, and one more catches up with every change since.
- The Workspace pane reads each repository with four Git processes instead of seven: one `git status` now gives the checked-out commit, branch, distance from upstream and changed files, and submodules are looked for only where `.gitmodules` exists. On Windows, where every process Git starts holds up the extension host for a moment, a listing of many repositories no longer leaves VS Code unresponsive for seconds.
- In a large workspace, the Workspace pane no longer waits for every repository before it shows the selected one. The selected repository, the repositories holding it and those inside it, such as its submodules, are also read on their own. Their status shows within moments of opening the pane, choosing a repository or changing one, while the rest are still read. Until then, the other repositories keep the status they last had.
- **Go to Branch, Tag or Commit…** no longer closes by itself just after opening: it brings the graph forward without giving it the keyboard, which the graph could otherwise take a moment after the picker had opened.
- The activity indicator beside the header no longer gives its buttons the `status` and `alert` roles, which ARIA does not allow on a button; a live region around each button announces it instead.

## [0.9.10] - 2026-10-03

### Changed

- Fit the header into one row: lighter view tabs; the repository, branch and view pickers as compact icon menus; and Search, Jump to HEAD, Refresh, Fetch, Compare, the Branches and Workspace panes and Settings & Tools as icon buttons with tooltips.
- Slim the branch status line, the branch focus bar and the actions hint to one short line each. The hint closes with a × button.
- Show a remote branch named like a local branch on the same commit, such as `origin/main` beside `main`, as a cloud at the end of the local branch's label; a remote's `HEAD`, such as `origin/HEAD`, joins a branch label the same way. Right-click the cloud for the remote branch's actions. A row with more than two labels shows the first one and a **+N** button that lists the rest and opens each one's menu.
- Show each author's initials beside their name in the graph.
- Shorten the README, and record where Branchwise came from, the license at each stage, and the third-party code it bundles in a new [provenance](docs/provenance.md) document.
- Redraw the icon as an open Git graph: a blue trunk with three commits, and an orange and a pink branch merged back into it for the bowls of the B, in the graph's own default lane colours and without a background tile. The graph's tab icon and the Source Control button use the same B, and the marketplace banner is now a neutral dark grey.

### Fixed

- Ship the license and copyright notices of the open-source packages bundled into the extension, such as simple-git and Preact, in `THIRD-PARTY-NOTICES.txt`. The file is generated from what the build bundles, and CI fails when it is out of date.

## [0.9.9] - 2026-10-02

### Added

- Search by committer, and by branch or tag name, which lists the commits those branches or tags point to. Type fields straight into the search box, such as `tag:v1.2` or `author:"Ann Lee"`, or tick **Regular expressions** to match patterns. Branches and tags whose names contain the search text are listed above the results.
- **Graph** and **Reflog** tabs in the header. The reflog becomes a full view of every move of HEAD and the local branches, filtered by ref, operation or text, with each operation coloured, commits that no branch reaches marked and listed on their own, and **Show in Graph**, **Create Recovery Branch**, **Check Out** and **Reset** on each entry. **Recover lost commits (reflog)** opens the tab.
- A **Statistics** tab: commits, contributors and active days for every branch or one local branch over the last 30 days, 90 days, year or all time, a grid of commits per day over the last year, and each contributor's commits, share and first and last commit, merged through `.mailmap`. **Count lines changed** adds lines added and deleted outside merges. Clicking a contributor searches the graph for their commits.
- Find repositories cloned inside other repositories, not only submodules, up to `nestedRepoSearchDepth` folders deep (3 by default; 0 turns it off). The Workspace pane becomes a tree that lists submodules and nested repositories under the repository holding them, by their path inside it, and each repository with others under it can be collapsed.
- Mark commits that no remote has yet with a dot, and commits on a tracked remote branch that are not pulled yet with a ring.
- Show commit messages with inline and fenced code, bold, italics and links, and link issue and merge request references such as `#12`, `GH-12`, `owner/repo#12` and `!12` to the repository's GitHub or GitLab remote.
- **Copy Short ID** and **Copy Full ID** buttons in the commit details, and **Copy Short Commit ID** in the commit menu.
- A **Jump to HEAD** button next to search, highlighted while the checked-out commit is out of sight. Down Arrow in the search box moves into the results.

### Fixed

- Wait for all of Git's output before reading it. On a busy machine, a large output such as a long log or ref list could be cut short without an error, because a Git process counted as finished 50 ms after it exited.

## [0.9.8] - 2026-10-01

### Changed

- Replace the icon with a B drawn as a Git graph: a trunk with three commits, and a branch merged back into it for each bowl. The graph's tab icon and the Source Control button use the same B.
- Rewrite the README around installing from Open VSX, with the features grouped by task, and move building from source to a new contributing guide.
- Publish releases to Open VSX through trusted publishing, so no Open VSX token needs to be stored, and to the VS Marketplace only when its token is configured. The packaging guide now walks through a release and the one-time setup.

## [0.9.7] - 2026-09-26

### Added

- A lint rule that reports hard-coded text in the webview.
- Tests that submit each classic action dialog and check the request, the action dispatch table, and the repository lock, with CI keeping `menus.tsx` function coverage at 80% or more.
- Rewritten tests for the Git queries and actions, repository discovery, the extension host, the menus and the webview utilities, so that each test can fail when the behaviour it names breaks. New checks include tags created on commits other than HEAD, branches that are never force-updated, and the walkthrough and guide the extension opens.

### Changed

- Rename the extension to Branchwise, `jcfurey.branchwise`: its commands and settings move from the `neo-git-graph.` prefix to `branchwise.`, settings saved under the old names are copied the first time Branchwise starts in each workspace, and the manifest no longer names the upstream author or sponsor.
- Replace the icons inherited from Git Graph with Branchwise's own: the Marketplace icon, the graph tab icons, and the Source Control button.
- Redraw the icons and illustrations inside the graph view, with the branch and tag glyphs in the same square as the others.
- Add a Getting Started step on branch focus and remote visibility, describe per-remote eye buttons and the clickable Uncommitted Changes row in the walkthroughs, and ship only the user guide, whose links now all resolve.
- Name the fork's maintainer in CODEOWNERS and override development dependencies with high-severity advisories (js-yaml, vite, serialize-javascript) and a moderate one (qs).
- Publish from a protected `release` environment after checking both registry tokens, pin third-party actions to commit SHAs, update the artifact actions, and allow a manual dry run of the release workflow.
- Remove the unused avatar code, its storage, and the Clear Avatar Cache command; activation deletes the old avatar cache once, and the deprecated `fetchAvatars` setting has no effect.
- Reword the graph's buttons, menus, dialogs, error titles, tooltips and settings descriptions, with new Simplified and Traditional Chinese translations. Confirmations name their action instead of asking whether you are sure, and their buttons repeat the action instead of saying Yes. Error titles use sentence case, the pickers say **Repository**, the commit columns are **Message** and **ID**, **Load More Commits** is **Load Older Commits**, the reset options say exactly what each mode keeps, and the uncommitted changes row counts files in the singular for one file. The translation check also covers the settings translations, and it reports empty or malformed entries instead of passing or crashing.
- Rewrite the build, test, lint, editor and CI configuration and the extension manifest. The watch build reports one start and one finish per round, including after an error without a location, shows esbuild's warnings, and a production build ships no source maps. The lint configuration keeps the project's conventions in one file, the translation check also compares the manifest's `%key%` references with `package.nls.json`, the manifest no longer lists the upstream authors, and the Nix development shell is gone.
- Release Branchwise under the Apache License 2.0 now that it has replaced everything it inherited; earlier versions remain available under the MIT License. The changelog links to asispts/neo-git-graph's for releases 0.6.0 and earlier instead of repeating them, the README's header, headings, and remaining feature and setting descriptions are rewritten, and bug reports and feature requests use issue forms that also ask for the Git version and any remote connection.

### Fixed

- Keep Git operation locks and watcher mutes when the graph is closed and reopened while an action is still running.
- Stage only the selected conflicted file when its name contains Git pathspec patterns such as `[ab].txt`.
- Read every Git log in UTF-8 regardless of the user's output encoding, preserving names and messages in the graph, history, and interactive rebase.
- Update vulnerable development dependencies and allow Marketplace publishing without Open VSX credentials.
- Keep a repository's saved settings when its folder is only unreachable for now, such as on an offline drive; only a folder that no longer exists loses them. A failure while handling a message from the graph or saving settings is logged instead of going unhandled, a repository path with a trailing slash no longer escapes the lock that keeps two Git actions from running at once, and a file-watcher hiccup no longer fails the graph.
- A file version or diff that fails to load is tried again the next time it is opened, instead of staying empty until it is closed; opening the same one twice at once runs Git once, a version Git cannot find is empty instead of showing the latest commit when a file in the working tree matches its name, and the focus badge's tooltip shows a branch name containing `$` as written.
- Configure Upstream selects the current upstream by name and sends nothing when it is unchanged, so an upstream named like the "None" choice is no longer removed. Save in Remotes sends nothing when the default push remote is unchanged, and no longer sends one that names a missing remote; renaming a remote to its own name sends nothing; Add Remote trims the name and URL; and a rebase confirmation starts on Cancel.
- Show branch names, revisions and error messages that contain `$` as written in the focus and history banners and the start-up errors, show "History at" in full for anything but a full commit ID, offer Retry after a failed history search, keep the current search when File History is given an empty path, and disable the View picker while a repository has no branches. The search button reports whether the search row is open, and Settings & Tools whether its menu is open.
- With auto-centring off, opening a commit's details keeps its row below the sticky headers, and Escape on that row closes them. E-mail links keep the `@`, an empty e-mail shows no `<>`, row labels follow Strong dimming like the graph, the row whose menu is open is drawn in full colour, double-clicking the checked-out branch runs no checkout, and worktree paths containing `$` show as written. Rows re-render only when their own menu opens, and the graph's lines are rebuilt only when they can change.
- A failed copy says why, instead of "Unable to Copy Copy Error Details to Clipboard". A finished action reloads the graph only while the repository shown when it started is still shown, commit details no longer stay loading after a commit-ID mismatch, the newest repository scan alone decides the list and its error, and a message named like a built-in property is reported as unknown instead of throwing.
- Checkbox labels wrap long repository paths and branch names instead of overflowing, focus returns to Initialize Repository once it finishes and its error shows the reason as written, and the graph's scrollbar thumb shows VS Code's pressed colour.
- Catch branch, tag and remote names that Git refuses before asking it: names with control characters, names starting with a dot, names with a part ending in `.lock`, and `HEAD`.
- Checkout Branch only switches to an existing local branch, and checking out, resetting to, cherry-picking or reverting a commit only accepts a commit ID, so none of them can restore a file and discard its uncommitted changes, create a branch, or read the value as a Git option. A reset only takes soft, mixed or hard, a merge that was already in progress reports Git's own error instead of "stopped on conflicts", and a tag cannot be named `HEAD`.
- Refresh the graph at least every two seconds while files keep changing, as during a build, instead of waiting until they stop; count changes to project lock files such as `yarn.lock` and to a shallow clone's depth, and watch a bare repository once.
- Open the graph when `branchwise.graphColours` holds something other than a list, using the default colours; cap whole-number settings at 1,000,000; keep a file history that was asked for while the graph was still opening; and list a repository reached through a symbolic link once in the repository search.
- Draw and lay out long histories much faster: a graph of 50,000 commits takes milliseconds instead of seconds, and one with thousands of branches no longer slows down out of proportion. The line from Uncommitted Changes to the checked-out commit stays grey all the way down.
- Open a file's diff once on a double-click in the commit details, show renamed paths in full in their tooltip even when they contain `$`, render folders nested thousands deep, toggle folders in a large commit quickly, and mark binary files as unavailable to assistive technology.
- Close an open context menu when the repository changes, and do nothing when showing or hiding a remote that is already in that state, when loading more commits with no branch selected, or when opening commit details with no repository.
- Offer only what applies on a remote's default-branch label, such as `origin/HEAD`: no Checkout, Delete Remote Branch or Focus entry, and double-clicking it does nothing. Renaming a branch to its own name sends nothing.
- Keep context menus inside the window near any edge, close them with Tab, and make ArrowUp from nothing go to the last item. Space never scrolls the page behind an open menu, a menu opened again starts without a highlight, and no divider appears at a menu's edge or twice in a row.
- A dropdown disabled while open, such as the branch list during a refresh, stays closed when it is enabled again. Its panel is placed again whenever its options change, arrow keys on its button no longer close it, closing it with its button keeps focus there, pointing at an option no longer scrolls the list, and its filter is named after the dropdown.
- Start a running operation's dialog on Hide and an error on Dismiss, so a quick Enter no longer stops Git or copies the error. A dialog skips a disabled first button when it opens, leaves an Escape that a control inside it used alone, shows no empty reason, keeps Tab within all of its controls, and stops its spinner when reduced motion is preferred.
- Load the graph when a commit has an unusual author line or a date Git leaves empty, showing that date as unknown, and open repositories without a work tree without the uncommitted-changes row.
- Show a merge's changes against its first parent in the commit details, even when there are none, instead of another parent's changes; list files whose type changed, such as a file that became a symbolic link; and read names and messages as UTF-8 whatever `i18n.logOutputEncoding` says.
- Sort the files and folders of the commit details in the display language, with numbers in numeric order, and ignore empty path segments.
- Resize table columns more predictably: a click on a column divider no longer fixes every width, only the primary button drags, a drag ends when the button is released outside the view, a drag never moves a divider the opposite way, and a repository change during a drag saves nothing to either repository.
- A request from the graph to the extension fails at once, instead of after 30 seconds, when its response is malformed or cannot be delivered.
- Relative commit dates move up a unit instead of reading "60 minutes ago" or "24 hours ago", round the same way for dates in the past and the future, and read "0 seconds ago" for a commit a moment ahead of the clock. The date column's tooltip keeps its date and time in the same time zone after the system's zone changes.
- Show the remaining webview text in VS Code's display language: the loading and startup messages, repository-load failures, timeouts, reflog dates, and elapsed times, and mark the page with that language.
- Keep keyboard focus on an entry moved in the interactive rebase and batch editors and announce its new position, keep the sync preview and its focus through background refreshes, and name Branches pane buttons with their full ref.
- Keep dropdown lists inside the window at any width, opening upwards when there is more room above, and keep the Branches and Workspace sidebar below the header when the header wraps.
- Keep the uncommitted-changes list, its focus, and its scroll position on screen while it refreshes, follow a staged file to its new group, and show large groups 200 files at a time.
- Apply changed settings to an open graph instead of on its next start, and read fractional or negative commit counts and search depths as whole numbers within range.
- Open menus activated with Enter, Space, or the context-menu key next to their button instead of in the window's top-left corner.
- Refresh the restore dialog when the file changed after its preview, instead of failing on every click with "Preview the restore again".
- Label an untracked nested repository in the uncommitted-changes list and explain it, with Open Its Graph, instead of failing when it is clicked.
- Rename or remove a remote with many branches in a moment instead of seconds, and prepare interactive rebases and batch cherry-picks or reverts with one Git process instead of one or two per commit.
- Keep the Branches pane and branch dropdown responsive with thousands of refs: menus no longer re-render every row, and long lists show 200 at a time with **Show more** or keyboard paging.
- Keep contents that a file restore replaces as a Git object and offer **Undo Restore**, and refuse to restore a file with unsaved editor changes, which saving later would silently undo.
- Keep failures of hidden or superseded Git operations visible in the header until Git Activity is opened, and keep a dialog opened by a double-click from closing on the second click.
- Open conflicted files in repositories that VS Code's Git extension does not track, open one-sided conflicts as files, and explain conflicts where both sides deleted the file.
- Open file diffs and restore previews while another view or Git action is running, instead of reporting that another operation is running.
- Show commits whose dates are out of range, such as `@99999999999999`, with an unknown date instead of an empty graph, and keep a failing graph or dialog from blanking the whole view.
- Name the Reset mode and merge parent choices for screen readers.
- Offer **Stop Git** while a push, pull, fetch, or other network action runs, so an unresponsive server no longer leaves the repository locked, and never let Git wait for a password typed in a terminal.
- Load the graph on Windows when a hidden remote has hundreds of branches, which exceeded the command-line limit.
- Refresh the graph after commits and other changes in linked worktrees and submodules, whose Git data lives outside their folder, and when a merge, cherry-pick, revert, rebase, or bisect starts or stops.
- List a repository once under its real path when a workspace folder is a subfolder of it or a symlink to it, and match Source Control and File History selections to that entry.
- Show the same repositories in the picker and the Workspace pane, follow added or removed workspace folders, respect the search depth for newly created repositories, and stop listing every repository ever viewed.
- Load the whole graph when a commit subject or author name contains a carriage return, and show an error instead of a silently truncated graph if Git's log output is incomplete.
- Reject invalid branch, tag, and remote names such as `a..b`, `x@{1}`, or `has space` before running Git; the previous check never saw Git's refusal.
- Activate and register every command even when the last viewed repository was deleted, a workspace folder is missing, or no folder is open, and skip folders of virtual workspaces instead of failing; virtual and untrusted workspaces are declared unsupported.
- Recognize repositories by Git's output and exit status instead of English or German "not a repository" text, so scanning behaves the same in every language.
- Accept a `git.path` that contains spaces or parentheses, such as `C:\Program Files\Git\bin\git.exe`, or lists several paths, and prefer the Git that VS Code's own Git extension found.
- Stop background reads from rewriting or locking the index while you commit, and keep refreshing the graph after reads; only actions that change a repository pause its file watcher.
- Detect merge conflicts from Git's exit status instead of its English output, so a conflicted merge in another language is no longer reported as successful, and explain how to continue or abort it.
- Ignore `log.showSignature`, forced color, and hidden untracked files in the user's Git configuration when reading Git output, so signed commits no longer end the graph or break details, history, and plans, and removing a worktree no longer discards untracked files that `status.showUntrackedFiles=no` hid.
- List branches without parsing `git branch`, so a rebase, bisect, or detached HEAD no longer adds phantom branches such as `(no`, and colored or translated Git output no longer breaks checkout or remote renames.
- Show exact names and line counts in commit details for files with non-ASCII characters, tabs, quotes, newlines, or backslashes, so their diffs, history, and restore work, and diff a file named like `0:foo` against its own staged version.
- Explain instead of deleting when a remote branch's remote is no longer configured; previously the name was cut by another remote's length. Checking out such a branch suggests its own path and creates an untracked local branch.
- Ignore a held Enter or Space key in dialogs and menus, and open destructive confirmations with focus on Cancel, so holding Enter on a menu item can no longer delete a branch, tag, or stash.
- Warn before restoring over local edits that `git status` hides, such as skip-worktree and assume-unchanged files, or a file whose on-disk name differs only in letter case or Unicode form.
- Refuse to restore a file into a submodule or nested repository, where the superproject cannot see or warn about local edits.
- Pass existing branch and tag names to Git so that names such as `-d` or `--output=x`, which fetches can create, are never read as options, and filter or merge a branch rather than a tag with the same name.
- Open `neo-git-graph:` documents only for full object IDs in repositories the extension has opened, so links and other extensions cannot pass options such as `--output` to `git show`.
- Disable the restore preview and restore buttons while a Git operation in that repository is still running, such as the preview's own diff still opening.

## [0.9.6] - 2026-09-23

### Added

- Click the Uncommitted Changes row to browse staged, unstaged, untracked, and conflicted files and open their native diff or merge editor.
- Failure-time UI screenshots, DOM snapshots, browser errors, and extension logs, with an automated failure/recovery check and a minimum-version VS Code smoke test in CI.
- Repeatable backend focus and VS Code interaction benchmarks for large histories, with timing reports and hover CPU profiles in Linux CI.
- Graph topology and rendering regression coverage for complex merges, partial history, both graph styles, zoom, resizing, and expanded details.
- Keyboard and contrast checks for graph focus and remote visibility in built-in light, dark, and high-contrast themes.
- Per-remote graph visibility controls with saved choices, consistent history searches, and automatic reveal when selecting a hidden remote branch.
- Horizontal scrolling within the Graph column for wide histories, using a scrollbar, trackpad or Shift+mouse wheel.
- Sticky column headings keep graph scrolling accessible deep in history; selecting a commit reveals its lane, with a **Reveal selected lane** button to return after panning.
- Selectable branch focus with full-colour direct history, muted merged history and gray unrelated commits, plus an option to keep all ancestors bright.
- Focus branches from their context menus, identify the target with a Focus badge, choose subtle or strong graph dimming, and pause/resume focus without losing the target.
- Submodule commit comparisons and parent pointer staging/unstaging.
- Workspace fetch with individual results and reviewed fast-forward updates.
- Push/pull commit previews, selected merged-branch cleanup, and guided Git bisect.
- Portable workflow UI checks, three-platform CI, and a large-history benchmark.
- Branches pane beside the graph listing local branches, remotes, tags and stashes with inline actions and a toggle that hides remote branches.
- Settings cog in the header that gathers the repository tools and opens the extension's settings.
- Getting Started walkthrough, a Learn more entry that opens the shipped guide, a first-use hint above the graph, and a menu button on every commit row.

### Changed

- Save focus mode, target, dimming, pause state, and Show Remote Branches per repository across graph reopening and VS Code restarts; document temporary search and scrolling state.
- Make fork VSIX packaging repeatable with `pnpm run package:vsix`, and verify upgrades and activation in an isolated VS Code profile.
- Gate tag publishing on matching fork identity/version and the full validation workflow; publish the same VSIX that passed package checks.
- Refresh fork installation instructions, shipped features, and remaining work in the README.
- Cancel superseded repository queries, restore focus after dialogs, and adapt controls to narrow windows.
- Localize the backend's error messages through `@vscode/l10n`, with Simplified and Traditional Chinese translations.
- Reuse the workspace repository scan between refreshes until a repository appears or vanishes.
- Remove the unused pre-RPC activation path and its duplicate configuration module.
- Share one field style between dialogs and pages, and replace the header's text glyphs with icons.
- Open the search row on demand from the header or with `/`, give advanced menu items plain-language names, and explain how to undo in the reset, checkout, delete, drop, rebase and force-push dialogs.

### Fixed

- Make uncommitted changes keyboard accessible, restore focus when closing details, count individual untracked files, and remove placeholder commit metadata from the changes row.
- Resolve staged diff contents to immutable blobs so reopening a file after staging shows the current changes.
- Avoid scanning all loaded commits for every row's keyboard tab stop; keep graph hover updates from rerendering text rows and reuse unchanged graph line paths.
- Keep explicitly cleared focus cleared after reopening, and save a current-branch fallback when the old target disappears.
- Merge individual preference updates so focus, column widths, and remote visibility cannot overwrite one another.
- Keep hidden remote labels readable using the theme's muted text color instead of fading the entire row.
- Give keyboard column-resize handles localized names and visible focus outlines.
- Place native select focus outlines outside the dropdown background for clearer contrast in dark themes.
- Restore saved remote visibility when reopening the graph, preserve it on remote rename, and remove obsolete preferences after remote deletion.
- Show graph-loading errors with a Retry button instead of empty history or an indefinite loading indicator.
- Keep detached-HEAD commits and their uncommitted changes visible in the all-branches graph.
- Ignore superseded graph, branch, and commit-details replies, including stale errors, and cancel obsolete graph reads.
- Include the webview-bridge regression tests in the extension test suite, with watcher recovery coverage.
- Clip graph lines to the actual column width so wide graphs cannot overlap commit text.
- Include staged-only submodule pointer changes in the workspace filter.
- Report a diff that VS Code cannot open instead of leaving the request pending.
- Keep dialog fields and checkboxes visible on themes whose input and dialog backgrounds match.

[Unreleased]: https://github.com/jcfurey/Branchwise/commits/main
