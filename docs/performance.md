# Graph performance measurements

Run these from the repository root with dependencies installed:

```sh
pnpm benchmark
pnpm benchmark:ui
```

The backend benchmark creates a disposable repository with merges, remote-only history, and
submodules. It measures history/search, workspace scanning, loading 300/1,000/3,000 rows and
loading the same rows again, finding the signed commits among 3,000, hiding one remote, focusing
local/remote branches, and cancellation.
It also lays out 10,000 rows with merges and a wide page of 1,000 tips whose parent lies beyond
the page. The last case previews **Push All** with 25 branches one commit ahead of their
upstreams, without contacting a remote. Each case runs five sequential samples.
The history page, the repository state, the conflict forecast and the three loads run twice: first
without a commit-graph file, which a fresh clone does not have, and then with one. The fixture turns
off Git's automatic maintenance, which could otherwise write that file between two samples.
The default fixture has 53,158 commits (including the submodule commit),
999 merges, 16 remote lanes, and 40 submodules.

The UI benchmark builds the production extension and runs an isolated VS Code workflow using
the same history topology without submodules. It measures 300, 1,000, and 3,000 loaded rows,
alternates the focused branch, hides/restores one remote, hovers commits, scrolls vertically,
pans horizontally, and loads five further 100-row pages. It asserts that each requested action
has reached its expected state. The normal UI suite excludes this slower diagnostic scenario.
Linux CI runs both benchmarks and uploads their reports and hover CPU profiles.

On Linux without a display, use `xvfb-run -a pnpm benchmark:ui`, or:

```sh
NGG_VSCODE_PATH=/usr/share/code/code NGG_HEADLESS=1 pnpm benchmark:ui
```

| Environment variable   | Default         | Applies to                                                   |
| ---------------------- | --------------- | ------------------------------------------------------------ |
| `NGG_BENCH_COMMITS`    | 50000           | Base history size; both benchmarks add merge/remote fixtures |
| `NGG_BENCH_SUBMODULES` | 40              | Backend submodule count                                      |
| `NGG_BENCH_ROWS`       | `300,1000,3000` | UI loaded-row counts, 300–10000                              |
| `NGG_BENCH_SAMPLES`    | 5               | UI samples per action, 3–20                                  |

Choose a base history larger than the largest row count plus `100 × samples`. The JSON reports
contain actual fixture sizes, all samples, medians, and nearest-rank p95 values. With three or
five samples p95 is simply the slowest sample, not a population estimate.

Reports go to `test-results/benchmark.json` and `test-results/benchmark-ui.json`. Load
`test-results/benchmark-hover-*.cpuprofile` in Chromium/VS Code developer tools to inspect CPU
work during hover. Runs replace these artifacts; copy them before comparing another change.

## What the timings mean

UI action timing starts inside Chromium immediately before the action. It ends after the expected
DOM state and two animation frames, so it includes Git/bridge latency, rendering, and a roughly
33–50 ms frame floor on this machine. Transport polling is outside the measured interval. Hover
samples also run with the CPU profiler enabled. Long tasks over 50 ms are collected separately.
The load-more samples begin at the configured row count and grow by 100 each time; all other
actions run at the configured count.

Vertical scrolling reports animation-frame intervals during 60 programmatic top/bottom scrolls.
Horizontal panning reports action-to-settled time, not a frame rate. These headless, GPU-disabled
measurements are not physical input-to-display latency or a substitute for testing real hardware.

Run comparisons sequentially on the same machine, VS Code version, build mode, and viewport.
Warm filesystem caches, JIT, garbage collection, hardware, and background activity affect results.
CI fails on incorrect behavior, not timing thresholds. Avoid treating small timing changes as
improvements without further samples.

## Findings from 2026-09-18

The recorded comparison uses Linux x64, a Ryzen Threadripper 3970X, VS Code 1.138.0 / Chromium 148,
a 1392 × 908 webview, and the 53,157-commit UI fixture. The baseline production code is `2e997e1`;
the comparison includes the graph-rendering changes described below. Raw results and the measured
medians are recorded in [the comparison data](benchmarks/2026-09-18.json).

Medians in milliseconds (baseline → this change):

| Loaded rows | Focus change  | Hide remote   | Hover        | Load more      |
| ----------- | ------------- | ------------- | ------------ | -------------- |
| 300         | 415.1 → 403   | 679 → 702.3   | 41.8 → 45.1  | 685.2 → 650    |
| 1000        | 484.2 → 469.4 | 854 → 788.4   | 43.1 → 43.8  | 759.5 → 765.4  |
| 3000        | 877.4 → 682.1 | 1388.2 → 1145 | 170.1 → 40.7 | 1259.2 → 972.4 |

At 3,000 rows the hover samples no longer contain tasks over 50 ms. Vertical scroll intervals
remain about 16.7 ms median / 33.3 ms p95, so this is not a claim of uniformly smooth scrolling.

The CPU profile identified a full commit-list scan repeated for every row when choosing the
keyboard tab stop. The table now chooses that row once per render. Hover also previously rendered
all text rows; it now updates the graph alone and reuses line geometry that has not changed.
Keyboard, hover, selection, focus, expanded details, and graph geometry remain regression-tested.

A trial replacing the two concurrent ancestry walks with a single parent-list walk did not improve
the backend measurement (about 340–350 ms versus 300–310 ms), so the existing implementation is
retained; it was bounded later, [as measured below](#branch-focus-in-long-histories-2026-12-26).
No ancestry cache was added here: branch tips alone would not invalidate cached ancestry after
shallow fetches or replacement-ref changes. Tests cover moved refs, skewed dates, and deepening a
shallow repository. The graph's own log is remembered since, under a key that covers both; see
[Refreshes that change no commit](#refreshes-that-change-no-commit-2026-12-26).

The graph still renders every loaded row. This batch removes measured repeated work without
changing scrolling, selection, or expanded-details behavior through virtualization. Large page
updates and occasional long frames remain at 3,000 rows; the reports provide a baseline for
evaluating virtualization or a correctly invalidated ancestry cache separately.

## Branches pane and branch dropdown, 2026-09-26

Every Branches pane row read the shared "active menu" signal, so opening any menu or dialog
re-rendered every row, and the pane and the branch dropdown rendered every matching ref. Rows now
subscribe only to whether their own menu is open, each list renders 200 rows with **Show more**,
and the dropdown renders the page of 200 matches that holds the active option, paging as the
arrow keys move.

This comparison renders the components in jsdom, not Chromium, with 3,000 and 10,000 each of
local branches, remote branches, and tags. Absolute times are far higher than in VS Code, where
the earlier Chrome measurements at 3,000 refs were 190 ms to open a menu and 956 ms to clear the
filter; what matters is whether a cost grows with the number of refs. Run it with
`NGG_BENCH_REFS=1 pnpm exec vitest run --project webview --reporter=verbose tests/webview/components/repository/RefsTiming.test.ts`,
which prints the medians as a `benchmark-refs` JSON line. Raw medians are in
[the comparison data](benchmarks/2026-09-26-refs.json).

Medians in milliseconds (before → after):

| Refs of each kind | Open a menu  | Filter keystroke | Clear the filter | Open the dropdown |
| ----------------- | ------------ | ---------------- | ---------------- | ----------------- |
| 3,000 each        | 285.9 → 1    | 724.4 → 101.4    | 4339.7 → 92.6    | 88.7 → 10.3       |
| 10,000 each       | 3033.7 → 0.8 | 9644.7 → 95.1    | 43960.3 → 95.4   | 500.5 → 6.4       |

Opening a menu no longer depends on the number of refs, and `RefsScale.test.ts` asserts that it
re-renders only the rows whose menu opened or closed, where it previously re-rendered all 9,001.
A filter keystroke still re-renders up to one page of each list.

## Uncommitted changes list, 2026-09-26

Every refresh, including one caused by auto-save, replaced the uncommitted-changes list with a
loading indicator and then rebuilt it, which dropped focus and the scroll position, and every
group rendered all of its files. The previous list now stays on screen, marked busy, until the
new one arrives, so rows that stay in their group keep their elements, focus, and scroll
position. When a refresh removes the focused row, focus moves to the same file in its new group
or to the row that took its place. Each group shows 200 files at a time with **Show more**.

This comparison renders the list in jsdom with 20,000 untracked files. Refresh is the render of
the refresh request plus the render of its answer. Run it with
`NGG_BENCH_WORKING_TREE=1 pnpm exec vitest run --project webview --reporter=verbose tests/webview/components/commit/WorkingTreeTiming.test.ts`,
which prints the medians as a `benchmark-working-tree` JSON line. Raw medians are in
[the comparison data](benchmarks/2026-09-26-working-tree.json).

Medians in milliseconds (before → after):

| Files  | Show the list | Refresh    |
| ------ | ------------- | ---------- |
| 20,000 | 1281.9 → 26.6 | 1386 → 6.4 |

## Signed-commit marks, 2026-10-06

Asking Git whether each signature is valid, with `%G?` in the graph's log, runs gpg or ssh-keygen
once for every signed commit. In a repository of 200 SSH-signed commits, that log took 4,628 ms,
against 22 ms without `%G?`. Git has no format placeholder that only says whether a commit is
signed. The graph therefore looks for a `gpgsig` or `gpgsig-sha256` header in the commits of the
loaded page, with one `git cat-file --batch --buffer` over their IDs, and leaves the check itself
to the commit details.

Medians in milliseconds of that read alone, on the 53,158-commit benchmark repository, beside the
whole load it adds to (where it runs after the log, alongside the working-tree status):

| Loaded rows | Load the graph | The read | Without `--buffer` | `rev-list --no-walk --header` |
| ----------- | -------------- | -------- | ------------------ | ----------------------------- |
| 300         | 347.5          | 9.4      | 13.9               | 12                            |
| 3,000       | 430.9          | 39       | 72.2               | 62.6                          |

The machine was shared and busy, so absolute times vary by tens of milliseconds between runs;
`pnpm benchmark` reports the read as `signedMarks3000`. Since it adds a measurable share to a
large load, the `branchwise.showSignatures` setting turns the marks, and the read, off.

## Refreshes that change no commit, 2026-12-26

Most refreshes come from a saved file, which changes no commit, yet each ran `git log --date-order`
again. Without a commit-graph file, which a fresh clone does not have, Git reads the whole history
before it prints the first row. The graph now keeps the last page of up to eight repositories, with
the signed commits found on it, and shows it again when Git would print the same.

That is known without asking for the log, because the log starts from commit IDs rather than branch
names, and an ID fixes a commit's contents and its parents. Three things can still give a commit
other parents. The `shallow` and `info/grafts` files are part of the key, with their contents and
the time of their last change, and are read again after the log, so that a page is not kept when one
of them changed meanwhile. While a `refs/replace/` ref exists nothing is kept, and otherwise the log
runs with `--no-replace-objects`, so one made while Git reads counts from the next load on. The refs
themselves are read on every load, so a commit, a fetch or a reset from anywhere is always seen.

Medians in milliseconds on the 53,158-commit benchmark repository, without the working-tree status:

| Loaded rows | Load the graph | Load it again |
| ----------- | -------------- | ------------- |
| 300         | 339.7          | 9             |
| 1,000       | 334            | 8.8           |
| 3,000       | 313            | 5.2           |

The machine was shared and busy. `pnpm benchmark` reports the second column as `graphReload300` to
`graphReload3000`.

## Branch focus in long histories, 2026-12-26

Branch focus, and the preview while the pointer rests on a branch, need to know which of the loaded
rows are in the branch's history, and which of those are on its first-parent line. A history of up
to 5,000 commits is still read whole. A longer one was printed whole as well, for a few hundred
rows. Git now lists only what the rows have and the branch lacks (`rev-list <rows> ^<tip>`), and the
first-parent line down to the common ancestor of the rows it has (`merge-base --octopus`). That is
the common ancestor of the rows without a parent on the page, often few however long the page is.
With more than 100 of them, as where many branches fork from far back, the first-parent line is read
whole instead: Git looks for the ancestor one row after another, which took 2 seconds for 375 of
them.

Medians of four runs in milliseconds (before → after), for the 300 newest rows of a repository with
300,000 commits:

| Commit-graph | Branch focus |
| ------------ | ------------ |
| Written      | 744.5 → 71   |
| None         | 2375.5 → 113 |

For 3,000 rows of the 53,158-commit benchmark repository, without a commit-graph, it is 374.5 → 95.

Git walks such a range by commit date, as it does for ahead and behind counts. An ancestor could be
missed only behind several commits that are dated before it and are not loaded rows themselves. The
graph lists children before their parents, so this takes a page of search results, or a branch the
graph does not show.

## Workspace scans and crowded branch labels, 2026-12-31

On an Apple M1 Pro with Node 24.24.0, Git 2.98.0 and VS Code 1.151.1, the median time to
list a repository and its 40 submodules fell from 660 to 412 ms. This is the
`workspaceSubmodules` case in `pnpm benchmark`, with three samples per build. The scan now
starts reading submodules as soon as Git identifies them, while the parent's status is still
running. The limit stays at eight repositories at a time. To place a nested repository, the
scan looks up its parent folders in a map instead of comparing every pair of repositories.

Two separate measurements isolate the work done in JavaScript. Each alternated the order of
the builds after a warm-up and checked that both produced the same answers.

| Operation                                                                      | Samples per build | Median before | Median after |
| ------------------------------------------------------------------------------ | ----------------: | ------------: | -----------: |
| Count 100,000 status records, including 5,000 renames                          |                15 |       8.14 ms |      2.87 ms |
| Group 1,000 local branches, their remote branches and 1,000 tags at one commit |                 7 |      91.14 ms |      0.32 ms |
| Group 3,000 of each at one commit                                              |                 7 |     770.85 ms |      0.80 ms |

Counting starts with the NUL-delimited output of `git status` already in memory. Grouping
measures `shownRefs` with the three kinds of refs interleaved, before drawing any labels.
Most commits have few labels and see little difference. The [comparison data](benchmarks/2026-12-31.json)
also records the normal VS Code benchmark against `c8df635`. At 3,000 rows, loading 100 more
still took about 0.7 seconds and hiding a remote about 0.75 seconds. Both still produced
main-thread tasks over 50 ms.
