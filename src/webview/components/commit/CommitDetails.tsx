import { signal } from "@preact/signals";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useRef, useState } from "preact/hooks";

import type { GitCommitDetails } from "@/backend/types";
import { abbrevCommit } from "@/shared/string";
import { AllFiles } from "@/webview/components/commit/AllFiles";
import { ContainingRefs } from "@/webview/components/commit/ContainingRefs";
import { FileTree } from "@/webview/components/commit/FileTree";
import { SignatureLine } from "@/webview/components/commit/SignatureBadge";
import { onCheckedOutLine, openEditMessage } from "@/webview/components/repository/EditCommit";
import { openSplitCommit } from "@/webview/components/repository/SplitCommit";
import { Icon } from "@/webview/components/ui/Icons";
import { Loading } from "@/webview/components/ui/Loading";
import { COMMIT_DETAILS_HEIGHT, TABLE_HEADER_HEIGHT } from "@/webview/constants";
import { closeCommitDetails } from "@/webview/lib/actions";
import { copyToClipboard } from "@/webview/lib/actions/clipboard";
import { CommitMessage, repositoryTracker } from "@/webview/lib/commit-message";
import { composing } from "@/webview/lib/composing";
import { Acts } from "@/webview/lib/host-features";
import { openAllCommitChanges } from "@/webview/lib/repository-actions";
import { repositoryState } from "@/webview/lib/repository-state";
import { shownColumns } from "@/webview/lib/stores";
import { getWebviewConfig, rowHeight } from "@/webview/lib/webview-config";
import { getFullDate } from "@/webview/utils/date";
import { buildFileTree, type FileTreeNode } from "@/webview/utils/fileTree";

/** Thickness of the line that closes off the details at the bottom, in pixels. */
const BOTTOM_LINE = 2;

/** Room kept below the details when they are scrolled into view without centring, in pixels. */
const MARGIN_BELOW = 8;

/**
 * How much of the top of the window the sticky headings cover: the page header, whose height
 * `MainHeader` keeps on the root element, and the heading row of the table the details are in.
 */
function stickyHeadings(row: HTMLElement) {
  const page = parseFloat(document.documentElement.style.getPropertyValue("--main-header-height"));
  const heading = row.closest("table")?.tHead;
  const table = heading ? heading.getBoundingClientRect().height : TABLE_HEADER_HEIGHT;
  return (Number.isFinite(page) ? page : 0) + table;
}

/**
 * Scroll the window so the details just opened can be read. By default they are centred;
 * otherwise the window moves as little as it can so the commit row above them stays clear of
 * the sticky headings and the details end a little above the bottom edge.
 */
function bringIntoView(row: HTMLElement) {
  const box = row.getBoundingClientRect();
  const view = window.innerHeight;
  if (getWebviewConfig().autoCenterCommitDetailsView) {
    window.scrollBy({ top: box.top + box.height / 2 - view / 2 });
    return;
  }
  const above = stickyHeadings(row) + rowHeight();
  if (box.top < above) {
    window.scrollBy({ top: box.top - above });
  } else if (box.bottom + MARGIN_BELOW > view) {
    window.scrollBy({ top: box.bottom + MARGIN_BELOW - view });
  }
}

/** The button in the top right corner of the details, under the row or docked. */
export function CloseDetailsButton({ onClick }: { onClick: () => void }) {
  const label = window.l10n.close;
  return (
    <button
      type="button"
      class="absolute top-1 right-1 cursor-pointer opacity-60 hover:opacity-100"
      title={label}
      aria-label={label}
      onClick={onClick}
    >
      <Icon width="24" height="24">
        <path d="M4.2 3.5 8 7.3l3.8-3.8.7.7L8.7 8l3.8 3.8-.7.7L8 8.7l-3.8 3.8-.7-.7L7.3 8 3.5 4.2z" />
      </Icon>
    </button>
  );
}

/**
 * The frame that opens under a table row: a fixed-height cell with a close button. The graph is
 * stretched by exactly its height, so the height never follows the content.
 */
export function DetailsRow({ children }: { children: ComponentChildren }) {
  const row = useRef<HTMLTableRowElement>(null);

  // Once per opening. Content arriving later, such as loaded details, does not scroll again.
  useEffect(() => {
    if (row.current !== null) {
      bringIntoView(row.current);
    }
  }, []);

  /** Close, and hand focus back to the row the details belong to without scrolling to it. */
  function close() {
    const owner = row.current?.previousElementSibling;
    closeCommitDetails();
    if (owner instanceof HTMLElement) {
      owner.focus({ preventScroll: true });
    }
  }

  return (
    <tr
      ref={row}
      data-details-row
      style={{ height: `${COMMIT_DETAILS_HEIGHT}px` }}
      onKeyDown={(event) => {
        // Escape belongs to the details, not to whatever listens further up, such as a dialog.
        if (event.key === "Escape" && !composing(event)) {
          event.preventDefault();
          event.stopPropagation();
          close();
        }
      }}
    >
      {/* Under the graph column, left empty so the lanes show through. */}
      <td />
      <td
        colSpan={shownColumns.value.length - 1 + (getWebviewConfig().showChangesColumn ? 1 : 0)}
        class="relative bg-btn p-0 align-top text-ui leading-4.5 whitespace-normal after:absolute after:inset-x-0 after:bottom-0 after:h-0.5 after:bg-line"
      >
        {/* Sized by the columns above it, never the other way round: a long line in the details,
            such as the two parents of a merge, must not widen the table past the window. */}
        <div
          class="overflow-hidden contain-inline-size"
          style={{ height: `${COMMIT_DETAILS_HEIGHT - BOTTOM_LINE}px` }}
        >
          {children}
        </div>
        <CloseDetailsButton onClick={close} />
      </td>
    </tr>
  );
}

/**
 * The address for a `mailto:` link. The parts either side of the last `@` are encoded on their
 * own, so the `@` itself stays readable to mail clients.
 */
function mailto(email: string) {
  const at = email.lastIndexOf("@");
  if (at < 0) {
    return `mailto:${encodeURIComponent(email)}`;
  }
  const local = encodeURIComponent(email.slice(0, at));
  return `mailto:${local}@${encodeURIComponent(email.slice(at + 1))}`;
}

/**
 * One line of commit facts. The template's text up to its first `{0}` is the bold label, the
 * value takes the placeholder's place, and the text up to the next `{0}` follows it. Each piece
 * is a separate node, so nothing in the template or the value is interpreted.
 */
function Fact({ template, children }: { template: string; children: ComponentChildren }) {
  const [label, after = ""] = template.split("{0}");
  return (
    <div class="truncate">
      <b>{label}</b>
      {children}
      {after}
    </div>
  );
}

function Author({ name, email }: { name: string; email: string }) {
  if (email === "") {
    return <>{name}</>;
  }
  return (
    <>
      {`${name} <`}
      <a class="text-inherit underline" href={mailto(email)}>
        {email}
      </a>
      {">"}
    </>
  );
}

/** How long a copy button says it copied, in milliseconds. */
const COPIED_FOR = 1500;

/** A small button that copies `text`, then says so for a moment. */
function CopyButton({ label, text }: { label: string; text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) {
      return;
    }
    const timer = setTimeout(() => setCopied(false), COPIED_FOR);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      class="ml-1.5 shrink-0 cursor-pointer rounded-sm px-1 text-xs text-muted hover:bg-btn-hover hover:text-fg focus:outline-1 focus:outline-focus"
      title={text}
      onClick={() => {
        // The button itself reads "Copied" for a moment.
        void copyToClipboard(window.l10n.typeCommitHash, text, true).then(setCopied);
      }}
    >
      {/* The label keeps its width while it reads "Copied". */}
      <span class="grid">
        <span class={`col-start-1 row-start-1 ${copied ? "invisible" : ""}`}>{label}</span>
        <span class={`col-start-1 row-start-1 ${copied ? "" : "invisible"}`} aria-live="polite">
          {copied ? window.l10n.copiedToClipboard : ""}
        </span>
      </span>
    </button>
  );
}

/** A commit's details under its row in the table. */
export function CommitDetails({ details }: { details: GitCommitDetails | null }) {
  return (
    <DetailsRow>
      <CommitDetailsContent details={details} />
    </DetailsRow>
  );
}

/**
 * A commit's facts and message beside the tree of the files it changed, or, when `stacked`, above
 * it, for a pane taller than it is wide. It fills its frame, which gives it its size.
 */
export function CommitDetailsContent({
  details,
  stacked = false
}: {
  details: GitCommitDetails | null;
  stacked?: boolean;
}) {
  // A new reply for the same commit builds the tree again; the tree keeps its folders by hash.
  const nodes = useMemo(
    () => (details === null ? null : buildFileTree(details.fileChanges)),
    [details]
  );

  if (details === null || nodes === null) {
    return <Loading class="h-full" />;
  }

  const l10n = window.l10n;
  return (
    <div class={stacked ? "flex h-full flex-col" : "flex h-full"}>
      <div
        class={`shrink-0 overflow-auto border-line p-2.5 select-text ${
          stacked ? "max-h-1/2 border-b pr-8" : "w-9/20 border-x"
        }`}
      >
        {/* Buttons that don't fit beside the ID go to the next line, so the ID is never squeezed
            down to its label; a panel too narrow for the ID itself cuts it short. */}
        <div class="flex flex-wrap items-center">
          <div class="min-w-0">
            <Fact template={l10n.detailCommit}>{details.hash}</Fact>
          </div>
          {/* One group, so the buttons go to the next line together before they part. */}
          <div class="flex flex-wrap items-center">
            <CopyButton label={l10n.copyCommitHashShort} text={abbrevCommit(details.hash)} />
            <CopyButton label={l10n.copyCommitHashFull} text={details.hash} />
            <Acts>
              {onCheckedOutLine(details.hash) && (
                <button
                  type="button"
                  class="ml-1.5 shrink-0 cursor-pointer rounded-sm px-1 text-xs text-muted hover:bg-btn-hover hover:text-fg focus:outline-1 focus:outline-focus"
                  onClick={() => openEditMessage(details.hash)}
                >
                  {l10n.editMessage + "…"}
                </button>
              )}
              {onCheckedOutLine(details.hash) && details.parents.length < 2 && (
                <button
                  type="button"
                  class="ml-1.5 shrink-0 cursor-pointer rounded-sm px-1 text-xs text-muted hover:bg-btn-hover hover:text-fg focus:outline-1 focus:outline-focus"
                  onClick={() => openSplitCommit(details.hash)}
                >
                  {l10n.splitCommit + "…"}
                </button>
              )}
            </Acts>
          </div>
        </div>
        <Fact template={l10n.detailParents}>{details.parents.join(", ")}</Fact>
        <Fact template={l10n.detailAuthor}>
          <Author name={details.author} email={details.email} />
        </Fact>
        <Fact template={l10n.detailDate}>{getFullDate(details.date)}</Fact>
        <Fact template={l10n.detailCommitter}>{details.committer}</Fact>
        <ContainingRefs hash={details.hash} />
        <SignatureLine hash={details.hash} />
        <CommitMessage body={details.body} tracker={repositoryTracker(repositoryState.value)} />
      </div>
      <FileList key={details.hash} details={details} nodes={nodes} stacked={stacked} />
    </div>
  );
}

/** Which files the details list: those the commit changed, or every file of its tree. */
export const fileListMode = signal<"changed" | "all">("changed");

const HEADER_BUTTON =
  "shrink-0 cursor-pointer rounded-sm px-1 hover:bg-btn-hover focus:outline-1 focus:outline-focus";

/**
 * The commit's files, with a header to choose between the changed files and all of them. The
 * choice holds for every commit opened after it; the filter starts empty for each commit.
 */
function FileList({
  details,
  nodes,
  stacked
}: {
  details: GitCommitDetails;
  nodes: Array<FileTreeNode>;
  /** Whether the list sits under the facts, as in a pane docked to the right, not beside them. */
  stacked: boolean;
}) {
  const [filter, setFilter] = useState("");
  const l10n = window.l10n;
  const mode = fileListMode.value;
  const choice = (value: typeof mode, label: string) => (
    <button
      type="button"
      aria-pressed={mode === value}
      class={`${HEADER_BUTTON} ${mode === value ? "bg-row-head font-medium text-fg" : "text-muted"}`}
      onClick={() => {
        fileListMode.value = value;
      }}
    >
      {label}
    </button>
  );
  return (
    <div
      class={`flex min-w-0 flex-1 flex-col ${stacked ? "min-h-0" : "mr-8 border-r border-line"}`}
    >
      <div
        class="flex shrink-0 items-center justify-between gap-2 border-b border-line-soft px-2 py-0.5 text-xs"
        data-file-list-header
      >
        <div role="group" aria-label={l10n.fileListShows} class="flex min-w-0 gap-0.5">
          {choice("changed", `${l10n.comparedFiles} (${details.fileChanges.length})`)}
          {choice("all", l10n.allFiles)}
        </div>
        {mode === "all" ? (
          <input
            type="search"
            class="w-40 min-w-0 rounded-sm border border-input-border bg-input px-1.5 text-input-fg focus:outline-1 focus:outline-focus"
            placeholder={l10n.filterFiles}
            aria-label={l10n.filterFiles}
            value={filter}
            onInput={(event) => setFilter(event.currentTarget.value)}
          />
        ) : (
          details.fileChanges.length > 0 && (
            <button
              type="button"
              class={HEADER_BUTTON}
              onClick={() => openAllCommitChanges(details.hash)}
            >
              {l10n.openAllChanges}
            </button>
          )
        )}
      </div>
      <div class="min-h-0 flex-1 overflow-x-hidden overflow-y-scroll py-1">
        {mode === "all" ? (
          <AllFiles hash={details.hash} changes={details.fileChanges} filter={filter} />
        ) : (
          <FileTree nodes={nodes} commitHash={details.hash} />
        )}
      </div>
    </div>
  );
}
