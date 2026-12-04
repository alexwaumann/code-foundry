import { useCallback, useEffect, useImperativeHandle, useRef, type RefObject } from "react";
import { defaultRangeExtractor, useVirtualizer, type Range } from "@tanstack/react-virtual";
import { type ShellRow } from "@/lib/shellSections";
import { cn } from "@/lib/utils";
import { useEventsStore } from "@/stores/events";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { useShellDragStore } from "@/shell/drag/state";
import { FOOTERS, type FooterSection, type Row } from "@/lib/tree";
import { HEADER_HEIGHT, ONE_LINE_ROW, ROW_GAP, rowGap } from "../rowSizes";
import { SidebarRow } from "../SidebarRow";
import { useShellListRows } from "./listRows";
import { DraftRowView, MainHeaderView, ShellQuietRowView, ShellThreadRowView } from "./ShellRows";
import { ThreadListbox } from "./ThreadListbox";
import type { ClickMods } from "./multiSelect";
import { useEdges } from "./useEdges";
import { edgeMask } from "../rail/railLook";
import { useJumpDigits } from "../jumpHints";

/**
 * The shell's thread list (docs/notes/shell-model.md, "Sidebar"; docs/notes/shell-16-sidebar.md),
 * in place of the classic SidebarList while the shell draws the window: the main list (Needs you,
 * then Active with the space's drafts below its pinned threads) scrolls on its own; the Working,
 * Snoozed and Archived footers sit under it as in the classic list (their caps, headers and
 * Snoozed and Archived rows are the classic ones). Rows are as tall as their content (a title
 * wraps to two lines; a row without a branch line or counts has no third line), so the panels
 * measure them. Keyboard, cursor and the context menu are the listbox's (ThreadListbox), shared with the rail.
 */

/** The most of the sidebar body a footer (header and rows) takes before its rows scroll. */
const FOOTER_CAPS: Readonly<Record<FooterSection, number>> = { working: 0.4, snoozed: 0.25, archived: 0.3 };
/**
 * The least of the sidebar body the main list (Needs you, Active) keeps while it has rows for it.
 * The caps add up to more than the list has room for when two or three footers are open: then the
 * footers give way (shorter than their caps, their rows scrolling), never Needs you and Active.
 */
const MAIN_MIN_SHARE = 0.25;

/** A main header's estimated height: its 22px toggle on the bottom, with room above it. */
const MAIN_HEADER_HEIGHT = 28;
/** A thread row's estimate before it is measured: three lines with a one-line title. */
const THREAD_ESTIMATE = 62;

type Panel = "main" | FooterSection;

function panelOf(row: ShellRow): Panel {
  return row.section === "working" || row.section === "snoozed" || row.section === "archived" ? row.section : "main";
}

/** The row of the thread being renamed; undefined when none is (or it has no row here). */
function renamingRow(rows: readonly ShellRow[], threadId: string | null): ShellRow | undefined {
  return threadId === null ? undefined : rows.find((r) => r.kind === "thread" && r.threadId === threadId);
}

function estimate(row: ShellRow | undefined): number {
  if (!row) return THREAD_ESTIMATE;
  if (row.kind === "header") return row.section === "needs" || row.section === "active" ? MAIN_HEADER_HEIGHT : HEADER_HEIGHT;
  if (row.section === "snoozed" || row.section === "archived") return ONE_LINE_ROW;
  return THREAD_ESTIMATE;
}

export type ScrollTo = (index: number) => void;

interface RowViewProps {
  row: ShellRow;
  selected: boolean;
  cursor: boolean;
  /** cmd+N's number on this row while cmd is held (JumpHint); null for none. */
  jump: number | null;
  onActivate: (row: ShellRow, mods?: ClickMods) => void;
}

function RowView({ row, selected, cursor, jump, onActivate }: RowViewProps) {
  switch (row.kind) {
    case "header":
      return row.section === "needs" || row.section === "active" ? <MainHeaderView row={row} /> : <SidebarRow row={row as Row} selected={false} cursor={false} onActivate={onActivate} />;
    case "draft":
      return <DraftRowView row={row} selected={selected} cursor={cursor} onActivate={onActivate} />;
    case "thread":
      if (row.section === "snoozed" || row.section === "archived") return <ShellQuietRowView row={row} selected={selected} cursor={cursor} jump={jump} onActivate={onActivate} />;
      return <ShellThreadRowView row={row} selected={selected} cursor={cursor} jump={jump} onActivate={onActivate} />;
  }
}

interface PanelRowsProps {
  rows: readonly ShellRow[];
  selectedKey: string | null;
  cursorKey: string | null;
  /** cmd+1..9's numbers by thread id while cmd is held (useJumpDigits); null while they do not show. */
  jumps?: ReadonlyMap<string, number> | null;
  onActivate: (row: ShellRow, mods?: ClickMods) => void;
  scrollTo: RefObject<ScrollTo | null>;
  maxHeight?: number;
  /** The main panel's floor: the most of it that the footers may not take (never more than its rows). */
  minHeight?: number;
  gap: number;
  paddingStart: number;
  paddingEnd: number;
  /**
   * The rail's scrolling look (a section card's list, docs/notes/sidebar-rail.md): no scrollbar,
   * and the edge with more to scroll to fades out.
   */
  fade?: boolean;
  testId: string;
  children?: React.ReactNode;
}

/** One panel's rows in its own scroll container, virtualized; each row is measured as drawn. */
export function PanelRows({ rows, selectedKey, cursorKey, jumps = null, onActivate, scrollTo, maxHeight, minHeight, gap, paddingStart, paddingEnd, fade = false, testId, children }: PanelRowsProps) {
  const ref = useRef<HTMLDivElement>(null);
  // The row being renamed stays drawn when scrolled out of the window: its field keeps the
  // rename, and its blur commits it as always (docs/notes/rename-flow.md).
  const renaming = useUiStore((s) => s.renamingThreadId);
  const renamingRowAt = rows.indexOf(renamingRow(rows, renaming) as ShellRow);
  const rangeExtractor = useCallback(
    (range: Range) => {
      const shown = defaultRangeExtractor(range);
      if (renamingRowAt < 0 || shown.includes(renamingRowAt)) return shown;
      return [...shown, renamingRowAt].sort((a, b) => a - b);
    },
    [renamingRowAt],
  );
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => ref.current,
    estimateSize: (i) => estimate(rows[i]),
    getItemKey: (i) => rows[i]?.key ?? i,
    overscan: 10,
    rangeExtractor,
    gap,
    paddingStart,
    paddingEnd,
  });
  useImperativeHandle(scrollTo, () => (i) => {
    // The first row under the panel's leading headers (Needs you, Active) brings them along: the top.
    const lead = rows.slice(0, i).every((r) => r.kind === "header");
    if (lead) virtualizer.scrollToOffset(0);
    else virtualizer.scrollToIndex(i, { align: "auto" });
  }, [virtualizer, rows]);
  const total = virtualizer.getTotalSize();
  const footer = maxHeight !== undefined;
  const edges = useEdges(ref, total);
  const mask = fade ? edgeMask(edges.top, edges.bottom) : undefined;
  return (
    <div
      ref={ref}
      // A footer's height is its basis: with room it is that tall; without (two or three footers
      // open on a short window) it shrinks with the others and its rows scroll.
      className={cn(footer ? "min-h-0 shrink overflow-y-auto" : "min-h-0 flex-1 overflow-y-auto", fade && "[scrollbar-width:none] [&::-webkit-scrollbar]:hidden")}
      style={{
        ...(footer ? { height: Math.max(0, Math.min(total, maxHeight)) } : null),
        ...(!footer && minHeight !== undefined ? { minHeight: Math.min(total, minHeight) } : null),
        ...(mask ? { maskImage: mask, WebkitMaskImage: mask } : null),
      }}
      data-testid={testId}
      data-fade-top={(fade && edges.top) || undefined}
      data-fade-bottom={(fade && edges.bottom) || undefined}
      onScroll={fade ? edges.onScroll : undefined}
    >
      {children}
      {rows.length > 0 && (
        <div style={{ height: total, position: "relative" }}>
          {virtualizer.getVirtualItems().map((vi) => {
            const row = rows[vi.index];
            if (!row) return null;
            // A header and a one-line row keep their fixed height; a thread or draft row is as tall as its lines.
            const fixed = row.kind === "header" || row.section === "snoozed" || row.section === "archived";
            return (
              <div
                key={row.key}
                ref={virtualizer.measureElement}
                data-index={vi.index}
                style={{ position: "absolute", top: 0, left: 0, right: 0, height: fixed ? estimate(row) : undefined, transform: `translateY(${String(vi.start)}px)` }}
              >
                <RowView row={row} selected={row.key === selectedKey} cursor={row.key === cursorKey} jump={row.kind === "thread" ? (jumps?.get(row.threadId) ?? null) : null} onActivate={onActivate} />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

/**
 * A footer's header box. Archived's and Snoozed's are drop targets for a thread row's drag, alone
 * or the dragged selection (ShellDnd hit-tests `data-drop-section`; docs/notes/sidebar-bulk-select.md):
 * Archived archives, Snoozed saves for later. Lit while a drop there would act.
 */
function FooterHeaderBox({ section, children }: { section: FooterSection; children: React.ReactNode }) {
  const target = section === "working" ? null : section;
  const dropping = useShellDragStore((s) => target !== null && s.section === target);
  return (
    <div
      // An inset ring, not a border: a border takes a pixel on each side, and the header would no
      // longer start where the rows start (e2e/sidebar.spec.ts "Working section").
      className={cn("shrink-0 rounded-md", dropping && "bg-cf-focus/15 ring-1 ring-cf-focus ring-inset")}
      style={{ height: HEADER_HEIGHT }}
      data-drop-section={target ?? undefined}
      data-drop-target={dropping || undefined}
    >
      {children}
    </div>
  );
}

export function ShellSidebarList({ bodyHeight }: { bodyHeight: number }) {
  const { rows, main, headers, footers } = useShellListRows();
  // While cmd is held: the number cmd+1..9 selects, on the rows they reach.
  const jumps = useJumpDigits(rows);
  const scrollMain = useRef<ScrollTo>(null);
  const scrollWorking = useRef<ScrollTo>(null);
  const scrollSnoozed = useRef<ScrollTo>(null);
  const scrollArchived = useRef<ScrollTo>(null);
  const loaded = useThreadsStore((s) => s.loaded);
  const listError = useThreadsStore((s) => s.error);
  const streamError = useEventsStore((s) => s.streamError);

  const panels: Readonly<Record<Panel, { rows: readonly ShellRow[]; scrollTo: RefObject<ScrollTo | null> }>> = {
    main: { rows: main, scrollTo: scrollMain },
    working: { rows: footers.working, scrollTo: scrollWorking },
    snoozed: { rows: footers.snoozed, scrollTo: scrollSnoozed },
    archived: { rows: footers.archived, scrollTo: scrollArchived },
  };
  const scrollToRow = (row: ShellRow) => {
    const panel = panels[panelOf(row)];
    const local = panel.rows.indexOf(row);
    if (local >= 0) panel.scrollTo.current?.(local);
  };

  // A rename started off screen (cmd+R, a menu's Rename) brings its row into view, and again when
  // the row moves to another panel; not on every list change, so the list stays put while typing.
  const renaming = useUiStore((s) => s.renamingThreadId);
  const renameRow = renamingRow(rows, renaming);
  const renamePanel = renameRow === undefined ? null : panelOf(renameRow);
  useEffect(() => {
    if (renameRow === undefined) return;
    scrollToRow(renameRow);
    // TanStack Virtual corrects for a row resized above the scroll offset it last saw. The row just
    // drawn for the field is measured again (its ResizeObserver) before the jump's scroll event
    // reaches the virtualizer, and that correction undoes the jump. So once it has been measured
    // (after the first frame's observers), it is scrolled to again.
    let raf = requestAnimationFrame(() => {
      raf = requestAnimationFrame(() => {
        scrollToRow(renameRow);
      });
    });
    return () => {
      cancelAnimationFrame(raf);
    };
    // oxlint-disable-next-line react/exhaustive-deps
  }, [renaming, renamePanel]);

  const loadError = streamError ?? listError;
  const emptyText = loaded ? null : loadError ? `Cannot list threads: ${loadError.replace(/\.+$/, "")}. Retrying…` : "Loading…";
  return (
    // Clipped: on a window too short for the main list's floor and the three headers, rows are cut
    // inside the list, never drawn over the status row under it.
    <ThreadListbox rows={rows} scrollToRow={scrollToRow} testId="thread-list" className="overflow-hidden" multiSelect>
      {({ selectedKey, cursorKey, activate }) => {
        const footer = (section: FooterSection) => {
          const header = headers[section];
          if (header === null) return null;
          const cap = bodyHeight > 0 ? Math.max(0, Math.floor(bodyHeight * FOOTER_CAPS[section]) - HEADER_HEIGHT) : Number.POSITIVE_INFINITY;
          return (
            // It may shrink (its header never does): see MAIN_MIN_SHARE.
            <div key={section} className="flex min-h-0 flex-col" data-testid={`sidebar-${section}`}>
              <FooterHeaderBox section={section}>
                <SidebarRow row={header} selected={false} cursor={false} onActivate={activate} />
              </FooterHeaderBox>
              <PanelRows
                rows={footers[section]}
                selectedKey={selectedKey}
                cursorKey={cursorKey}
                jumps={jumps}
                onActivate={activate}
                scrollTo={panels[section].scrollTo}
                maxHeight={cap}
                gap={rowGap(section)}
                paddingStart={0}
                paddingEnd={footers[section].length > 0 ? 4 : 0}
                testId={`sidebar-${section}-rows`}
              />
            </div>
          );
        };
        return (
          <>
            <PanelRows
              rows={main}
              selectedKey={selectedKey}
              cursorKey={cursorKey}
              jumps={jumps}
              onActivate={activate}
              scrollTo={scrollMain}
              minHeight={bodyHeight > 0 ? Math.floor(bodyHeight * MAIN_MIN_SHARE) : undefined}
              gap={ROW_GAP}
              paddingStart={0}
              paddingEnd={8}
              testId="sidebar-main"
            >
              {rows.length === 0 && emptyText !== null && (
                <p className="px-2 py-4 text-caption break-words" data-testid="thread-list-empty">
                  {emptyText}
                </p>
              )}
            </PanelRows>
            {FOOTERS.map(footer)}
          </>
        );
      }}
    </ThreadListbox>
  );
}
