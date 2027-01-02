import { type ReactNode, type SyntheticEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { observeElementOffset, useVirtualizer, type VirtualItem } from "@tanstack/react-virtual";
import { ArrowDown } from "lucide-react";
import { buildRows, buildTurns, decodeTimelineKey, foldingTurn, rowHolding, rowTurns, type TimelineRow } from "@/lib/threadTimeline";
import { deferTurnFolds, foldDeferredTurns, getThreadItems, setTurnFolded, structOf, useDeferredTurns, useSetupShown, useThreadLoaded, useTimelineKeys, useTurnFolds, watchTurnEnds } from "@/stores/thread";
import { setupRowPhase } from "@/lib/threadSetup";
import { registerTimeline } from "@/stores/cite";
import { useThreadsStore } from "@/stores/threads";
import { useWorkers } from "@/stores/lineage";
import { useWorkerAgents } from "@/stores/agents";
import { groupAgents, workerRuns } from "@/lib/workerRuns";
import { pinIndex } from "@/lib/workerPin";
import { heldScroll, spacerAfterGrowth } from "@/lib/timelineHold";
import { keepTimelinePlace, placeRow, placeTop, timelinePlace, type TimelinePlace } from "@/lib/timelinePlace";
import { scrollIntent, wheelLeavesBottom, wheelMovesListUp, wheelPixels, type ScrollSample } from "@/lib/scrollIntent";
import { FoldInPlaceContext, HoldTopContext, KeepRowContext, PinnedCardContext } from "./context";
import { PromptRail } from "./PromptRail";
import { RowBoundary } from "./RowError";
import { TimelineRowView } from "./rows";
import type { TimelineBridge } from "./timelineBridge";
import { createTurnActivity, TurnActivityContext, turnActivityHandlers } from "./turnActivity";
import { WorkerPin } from "./WorkerPin";

/** Within this many px of the bottom the list follows new content. */
const PIN_SLACK = 48;
/** A scroll this soon (ms) after the user's wheel, touch or key input is theirs. */
const USER_SCROLL_MS = 400;
/** How long (ms) after a card asks for it its top is held (HoldTopContext): the resize's layout passes. */
const HOLD_MS = 400;
/** The space above the first row. */
const PADDING_START = 28;
/** How long (ms) after its first rows a list that mounted at the place it was left at is put back there as its rows are measured. */
const PLACE_MS = 600;
/** Keys that scroll the list. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End", " "]);
/** A page's frame under the pointer (an inline page card's): its wheel never reaches the list (lib/scrollIntent.ts). */
const HOVERED_FRAME = "iframe:hover";

/**
 * Whether an event happened in the list's own DOM. React bubbles events from portals (a
 * row's menu or hover card) through the list: those scroll themselves, not the list, and
 * are no input to it.
 */
function inList(e: SyntheticEvent<HTMLElement>): boolean {
  return e.target instanceof Node && e.currentTarget.contains(e.target);
}

/**
 * The virtualizer's row measurements, current. Its `measurementsCache` is only refreshed when
 * it recomputes them (getMeasurements, private; getTotalSize runs it): a row measured as it
 * mounted is not in it until then, and a start read from it is off by that row's change.
 */
function measurements(v: { getTotalSize(): number; measurementsCache: VirtualItem[] }): VirtualItem[] {
  v.getTotalSize();
  return v.measurementsCache;
}

/** A first guess of a row's height before it is measured. */
function estimate(r: { type: string; page?: string; lines?: readonly unknown[]; folded?: boolean } | undefined): number {
  switch (r?.type) {
    case "user":
      return 72;
    case "steer":
      return 64;
    case "text":
      return 64;
    case "header":
      return 28;
    case "gutter":
      return 28;
    case "workers":
      // A folded card is its title line; an open one a line per worker more.
      return r.lines && !r.folded ? 34 + 25 * r.lines.length : 34;
    case "peer":
      return 26;
    case "strip":
      return 26;
    case "system":
      return 46;
    case "html":
      return r.page ? 78 : 180;
    case "theme":
      return 132;
    case "changes":
      // Its margins and a line or two of 26px.
      return 56;
    default:
      return 26;
  }
}

const NO_ROWS: TimelineRow[] = [];

/**
 * The timeline's rows from the items' structure (lib/threadTimeline); text deltas do not rebuild it.
 * None before the thread's log arrives (its Watch's snapshot): the rows the thread's summary
 * alone gives (its setup's, a live header) would show without the messages above them, which
 * then arrive and push them down under the reader's pointer.
 */
function useRows(threadId: string, working: boolean, strips: boolean): TimelineRow[] {
  const loaded = useThreadLoaded(threadId);
  const keys = useTimelineKeys(threadId);
  const folds = useTurnFolds(threadId);
  const deferred = useDeferredTurns(threadId);
  const shown = useSetupShown(threadId).size > 0;
  const setup = useThreadsStore((s) => setupRowPhase(s.byId[threadId]?.setup, shown));
  const workers = useWorkers(threadId);
  const runs = useWorkerAgents(threadId);
  const creator = useThreadsStore((s) => s.byId[threadId]?.createdBy ?? "");
  const turns = useMemo(() => buildTurns(keys.map(decodeTimelineKey)), [keys]);
  const { agents, grouped } = useMemo(() => groupAgents(turns, runs, threadId, creator), [turns, runs, threadId, creator]);
  const rows = useMemo(() => buildRows(turns, { grouped, fold: (k) => folds[k], deferred: (e) => deferred[e] === true, working, strips, setup }), [turns, grouped, folds, deferred, working, strips, setup]);
  // The turns this thread's workers started read as one card per run.
  const all = useMemo(() => workerRuns(rows, { self: threadId, creator, workers, agents, fold: (k) => folds[k] }), [rows, threadId, creator, workers, agents, folds]);
  return loaded ? all : NO_ROWS;
}

/**
 * The conversation, virtualized (@tanstack/react-virtual, already used by the PR surface):
 * only rows near the viewport mount, each measured once rendered, so a thread of thousands
 * of rows stays cheap. It sticks to the bottom like a live chat while the user is there
 * (new rows, growing text), and stays put once they scroll up. Only the user unpins it: a
 * scroll away from the bottom right after their wheel, touch, scroll key or a drag of the
 * scrollbar, or an upward one with the pointer over a page's frame, whose wheel goes to the
 * page (lib/scrollIntent.ts). Scrolls nobody asked for (the virtualizer keeping rows in place
 * while it measures the ones above, the browser clamping a shrinking list) never do, or the list
 * would stop short of the last rows (a finished turn's answer under the composer). A turn's
 * header keeps its place on screen when the user folds or unfolds the turn with it. A turn that
 * ends folds only while the list is pinned; scrolled up, it stays open under the reader (its
 * header turns from "Working" into "Worked for" in place) and folds once the list is pinned
 * again. Leaving the thread forgets its fold and expand choices (ThreadPane's WatchedThread):
 * every finished turn is folded on the next visit. A visit to one of its subagent runs is not
 * leaving it. Leaving keeps the reader's place, though (`place`, lib/timelinePlace.ts): a list
 * left scrolled up opens there again, one left following the bottom opens at the bottom. While
 * the thread is on a turn (`strips`: working, or waiting on the user), that turn's runs of work
 * show as strip rows. `bottomInset` is the floating composer's height: the last row scrolls clear
 * of it. Away from the bottom, a "Jump to bottom" chip floats above the composer; it scrolls down
 * and pins the list again. With a `bridge` the row above the composer has it instead
 * (ComposerRow), and the live turn's message is told to it for the elapsed time.
 */
export function Timeline({
  threadId,
  working,
  strips,
  bottomInset,
  inset,
  rail = false,
  bridge,
}: {
  threadId: string;
  working: boolean;
  strips: boolean;
  bottomInset: number;
  inset?: number;
  /** The row above the composer (ComposerRow): it shows Jump to bottom and the live turn's time; no chip then. */
  bridge?: TimelineBridge | undefined;
  /** The prompt rail in the left gutter (PromptRail): the content pane's thread only, not the inline view. */
  rail?: boolean;
}) {
  const rows = useRows(threadId, working, strips);
  // The live worker card's title line, kept in sight at the top (WorkerPin).
  const pinAt = useMemo(() => pinIndex(rows), [rows]);
  const pinRow = rows[pinAt];
  const pinKey = pinRow?.key ?? "";
  const stick = useMemo(() => (pinRow?.type === "workers" ? { index: pinAt, offset: "var(--wcard-top)", node: <WorkerPin row={pinRow} /> } : undefined), [pinAt, pinRow]);
  const overlay = useCallback(
    (o: TimelineOverlay<TimelineRow>) => <PromptRail threadId={threadId} list={o.list} rows={o.rows} bottomInset={o.bottomInset} />,
    [threadId],
  );
  const unfold = useMemo(() => unfoldTurnOf(threadId), [threadId]);
  const turnOf = useMemo(() => rowTurns(rows), [rows]);
  // The live header's message, the start of the turn's elapsed time (rows.tsx HeaderRow).
  const since = useMemo(() => {
    const live = rows.find((r) => r.type === "header" && r.live);
    return live?.type === "header" ? live.since : "";
  }, [rows]);
  useLayoutEffect(() => {
    bridge?.setSince(since);
  }, [bridge, since]);
  useLayoutEffect(
    () => () => {
      bridge?.setSince("");
    },
    [bridge],
  );
  return (
    <PinnedCardContext.Provider value={pinKey}>
      <TimelineList
        threadId={threadId}
        rows={rows}
        bottomInset={bottomInset}
        renderRow={renderTimelineRow}
        turns
        turnOf={turnOf}
        place={threadId}
        unfold={unfold}
        holding={rowHolding}
        inset={inset}
        overlay={rail ? overlay : undefined}
        bridge={bridge}
        stick={stick}
      />
    </PinnedCardContext.Provider>
  );
}

/**
 * Unfolds the turn whose fold hides an item (an answered question's row, for the find
 * bar); false when no fold hides it. Read from the items, not the rows on screen, so it
 * holds right after a fold changed in the same tick.
 */
function unfoldTurnOf(threadId: string): (rows: readonly TimelineRow[], itemId: string) => boolean {
  return (_rows, itemId) => {
    const turn = foldingTurn(buildTurns(getThreadItems(threadId).map(structOf)), itemId);
    if (turn === "") return false;
    setTurnFolded(threadId, turn, false);
    return true;
  };
}

function renderTimelineRow(row: TimelineRow) {
  return <TimelineRowView row={row} />;
}

/** TimelineList's `stick` track: from the row's measured top (plus the offset) to the list's end, the row's insets left and right. */
function StickTrack({ v, stick, inset }: { v: { getTotalSize(): number; measurementsCache: VirtualItem[] }; stick: { index: number; offset: string; node: ReactNode }; inset: number }) {
  const total = v.getTotalSize();
  const start = measurements(v)[stick.index]?.start;
  if (start === undefined) return null;
  return (
    <div
      className="stick-track"
      data-testid="thread-stick-track"
      style={{ left: inset, right: inset, top: `calc(${String(start)}px + ${stick.offset})`, height: `calc(${String(total - start)}px - ${stick.offset})` }}
    >
      {stick.node}
    </div>
  );
}

/** The row keyed by the item's id: a TimelineList's rows that are each one item (Ember's chat). */
function ownRow<R extends ListRow>(rows: readonly R[], itemId: string): R | undefined {
  return rows.find((r) => r.key === itemId);
}

/** A row of a TimelineList: its stable key and its type (the estimate's and the turn spacing's). */
export interface ListRow {
  key: string;
  type: string;
}

/** What a TimelineList offers a layer drawn over it (the prompt rail). Stable for the list's life. */
export interface TimelineListApi {
  /** The scrolling list; null before it mounts. */
  scroller(): HTMLDivElement | null;
  /** A row's top as an offset in the list (measured, else estimated); undefined for no such row. */
  rowStart(index: number): number | undefined;
  /** Scrolls a row to just under the list's top (the virtualizer's own scrollToIndex); the list stops following the bottom. */
  scrollToRow(index: number): void;
}

/** What a TimelineList's overlay is drawn from. */
export interface TimelineOverlay<R extends ListRow> {
  list: TimelineListApi;
  rows: readonly R[];
  bottomInset: number;
}

/**
 * The timeline's list (Timeline above): rows virtualized, following the bottom while
 * pinned, keeping the reader's place when rows change. `turns`: the rows are the thread's
 * turns, which fold when they end (pinned); the subagent view's rows (SubagentPane) are no
 * turns.
 */
export function TimelineList<R extends ListRow>({
  threadId,
  rows,
  bottomInset,
  renderRow,
  estimateRow = estimate,
  turns = false,
  place,
  citable = turns,
  unfold,
  holding = ownRow,
  turnOf,
  inset = 40,
  overlay,
  bridge,
  stick,
}: {
  threadId: string;
  rows: readonly R[];
  bottomInset: number;
  renderRow: (row: R) => ReactNode;
  estimateRow?: (row: R | undefined) => number;
  turns?: boolean;
  /**
   * The id the reader's place is kept under across mounts (lib/timelinePlace.ts): a list left
   * scrolled up mounts there again. Without it every mount starts at the bottom.
   */
  place?: string;
  /** The cite layer can bring its rows into view (stores/cite registerTimeline): the thread's own timeline (turns) and Ember's chat; when a thread shows twice (a pane and an inline thread) the newest mounted answers. */
  citable?: boolean;
  /** Opens what folds the item away (Ember's work row, a thread's folded turn), for the cite layer and the find bar; false when nothing hides it. */
  unfold?: (rows: readonly R[], itemId: string) => boolean;
  /** The row that shows an item (TimelineHandle.rowOf): its own, else one it is drawn in. Unset: the row keyed by its id. */
  holding?: (rows: readonly R[], itemId: string) => R | undefined;
  /**
   * Each row's turn, by index ("" for none; lib/threadTimeline rowTurns): the row carries it
   * as `data-turn`, and the pointer over it or the keyboard focus in it makes that turn
   * active for its gutter (turnActivity.ts). Absent: no turns to track.
   */
  turnOf?: readonly string[];
  /** The rows' left and right inset in px (40 in a thread's tab, less in an inline one). */
  inset?: number | undefined;
  /** A layer over the list, outside the scroller (the thread's prompt rail in the left gutter). */
  overlay?: ((o: TimelineOverlay<R>) => ReactNode) | undefined;
  /** Jump to bottom is the composer row's (ComposerRow): the list tells it when it is away and draws no chip. */
  bridge?: TimelineBridge | undefined;
  /**
   * What stands in for a row's top line and sticks under the list's top edge once that row
   * scrolls above it (the live worker card's title, WorkerPin): drawn first in the rows'
   * column, in a track from the row's top plus `offset` (a CSS length) to the list's end,
   * placed from the virtualizer's measurements, so it is there whether the row is mounted or
   * not. It sticks natively (`position: sticky` inside the track), with no frame of lag.
   */
  stick?: { index: number; offset: string; node: ReactNode } | undefined;
}) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const [activity] = useState(createTurnActivity);
  const tracksTurns = turnOf !== undefined;
  const activityHandlers = useMemo(() => (tracksTurns ? turnActivityHandlers(activity) : undefined), [activity, tracksTurns]);
  // The place this list was left at, read once: it mounts there, unpinned, instead of at the bottom.
  const [left] = useState<TimelinePlace<R> | undefined>(() => (place === undefined ? undefined : timelinePlace<R>(place)));
  const pinned = useRef(left === undefined);
  /** When the user last gave scroll input (wheel, touch, key, a press that moved the list); Infinity while a pointer is down on the list (its scrollbar). */
  const userInput = useRef(-Infinity);
  /**
   * The place the list was left at, while it is being put back: the rows are estimates until
   * they render, so the place's row moves as it and the rows above it are measured, and each
   * layout pass scrolls to it again (applyPlace). The user's own input, a pin or a jump to a row ends it.
   */
  const placing = useRef<TimelinePlace<R> | null>(left ?? null);
  const anchor = useRef<TimelinePlace<R> | null>(null);
  const placeUntil = useRef(0);
  /** The scrolls the list has seen: a wheel asks whether its own came. */
  const scrolls = useRef(0);
  const markInput = useCallback(() => {
    placing.current = null;
    if (userInput.current !== Infinity) userInput.current = performance.now();
  }, []);
  /** Where the scroller was when last seen (a scroll, a resize, a change of rows): what scrollIntent compares a scroll with. */
  const seen = useRef<ScrollSample>({ top: 0, height: 0 });
  const noteScroll = useCallback(() => {
    const el = scrollRef.current;
    if (el) seen.current = { top: el.scrollTop, height: el.scrollHeight };
  }, []);
  const [atBottom, setAtBottom] = useState(left === undefined);
  /** Pins the list (it follows the bottom again); the turns left open while it was scrolled up fold. */
  const pin = useCallback(() => {
    pinned.current = true;
    placing.current = null;
    if (turns) foldDeferredTurns(threadId);
  }, [threadId, turns]);

  // A turn's end arrives: scrolled up, the turn stays open (decided inside the store update
  // that brings the turn_end, so the rows never render folded first).
  useLayoutEffect(() => {
    if (!turns) return;
    return watchTurnEnds(threadId, (ids, reply) => {
      if (pinned.current) return;
      if (reply) bridge?.replyBelow();
      deferTurnFolds(threadId, ids);
    });
  }, [bridge, threadId, turns]);
  /**
   * Tells the virtualizer where the scroller is now. It hears of a scroll from the scroll
   * event, a frame after the scroll: a list this code just scrolled (to the bottom, to the
   * place it was left at) would paint that frame with the rows of the offset before. Called
   * in a layout effect, the rows of the new offset render before the paint.
   */
  const syncOffset = useRef<() => void>(() => {});
  // oxlint-disable-next-line react/incompatible-library -- TanStack Virtual returns unstable functions by design.
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => estimateRow(rows[i]),
    overscan: 8,
    paddingStart: PADDING_START,
    // The virtualizer starts where the list will be, not at the top: it only hears of a
    // scroll a frame later, and until then would render the first rows under a viewport that
    // is already somewhere else (a blank frame on every switch to a long thread). At the
    // bottom (the browser clamps the overshoot), or at the place the list was left at, from
    // the estimates since nothing is measured yet.
    initialOffset: () => {
      const row = left && placeRow(left, rows);
      if (!left || !row) return Number.MAX_SAFE_INTEGER;
      let start = PADDING_START;
      for (let i = 0; i < row.at; i++) start += estimateRow(rows[i]);
      // The row's start, however far into it the reader was: the row itself must render to be
      // measured, and the virtualizer moves on by what a row that starts above its offset
      // grows when measured, which would take it past this one. applyPlace then scrolls to the place itself.
      return Math.max(Math.min(placeTop(left, start, row.own), start), 0);
    },
    paddingEnd: bottomInset + 8,
    // A row scrolled to its start (the prompt rail's jump) lands this far under the top.
    scrollPaddingStart: 16,
    useFlushSync: false,
    observeElementOffset: (instance, cb) => {
      syncOffset.current = () => {
        const el = instance.scrollElement;
        if (el && instance.scrollOffset !== el.scrollTop) cb(el.scrollTop, false);
      };
      return observeElementOffset(instance, cb);
    },
    getItemKey: (i) => rows[i]?.key ?? i,
  });

  // A row whose top is held on screen while it resizes (holdTop), and the spacer under the
  // rows that lets a held card at the bottom shrink without moving (lib/timelineHold.ts).
  const held = useRef<{ el: HTMLElement; top: number; until: number; foldFrom?: number } | null>(null);
  const spacerRef = useRef<HTMLDivElement>(null);
  // The spacer's height and the rows' height when it was last set.
  const spacer = useRef({ px: 0, rows: 0 });
  const setSpacer = useCallback((px: number) => {
    spacer.current = { px, rows: innerRef.current?.offsetHeight ?? 0 };
    if (spacerRef.current) spacerRef.current.style.height = `${String(px)}px`;
  }, []);
  const holdTop = useCallback((el: HTMLElement) => {
    held.current = { el, top: el.getBoundingClientRect().top, until: performance.now() + HOLD_MS };
  }, []);
  /** Puts a held row's top back where it was; false when no row is held. */
  const restoreHeld = useCallback((): boolean => {
    const h = held.current;
    const el = scrollRef.current;
    if (!h || !el) return false;
    if (performance.now() > h.until || !h.el.isConnected) {
      held.current = null;
      return false;
    }
    const moved = h.el.getBoundingClientRect().top - h.top;
    const still = Math.abs(moved) < 0.5;
    const fold = h.foldFrom !== undefined;
    if (still && !fold) return true;
    const rows = innerRef.current?.offsetHeight ?? 0;
    if (!still) {
      const next = heldScroll({ scrollTop: el.scrollTop, contentHeight: rows, clientHeight: el.clientHeight }, moved);
      if (!fold) setSpacer(next.spacer);
      el.scrollTop = next.scrollTop;
    }
    // A fold's row has its new height: the hold is over, or a stream under it would unpin the list.
    if (fold && rows !== h.foldFrom) held.current = null;
    const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK;
    pinned.current = bottom;
    setAtBottom(bottom);
    return true;
  }, [setSpacer]);
  const foldInPlace = useCallback(
    (el: HTMLElement, change: () => void) => {
      held.current = { el, top: el.getBoundingClientRect().top, until: performance.now() + HOLD_MS, foldFrom: innerRef.current?.offsetHeight ?? 0 };
      // The click on the fold's toggle counted as input in the list; the scrolls it causes are not.
      userInput.current = -Infinity;
      flushSync(change);
      restoreHeld();
    },
    [restoreHeld],
  );

  const toBottom = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (restoreHeld()) return;
    // Rows growing under a held card's spacer take its place, so their end stays put.
    const s = spacer.current;
    if (s.px > 0) setSpacer(spacerAfterGrowth(s.px, s.rows, innerRef.current?.offsetHeight ?? 0));
    el.scrollTop = el.scrollHeight;
    syncOffset.current();
  }, [restoreHeld, setSpacer]);

  // The cite layer brings a quoted item's row into view (stores/cite.ts): the thread's
  // own timeline (its rows are the turns) or Ember's chat, not a subagent's.
  const rowsRef = useRef(rows);
  const unfoldRef = useRef(unfold);
  const holdingRef = useRef(holding);
  const insetRef = useRef(bottomInset);
  useLayoutEffect(() => {
    rowsRef.current = rows;
    insetRef.current = bottomInset;
    unfoldRef.current = unfold;
    holdingRef.current = holding;
  });
  /**
   * Scrolls to the place the list was left at; false when no place is being put back. With
   * no rows yet (a first snapshot on its way) it waits. When nothing of the place is in the
   * rows, the list opens at the bottom instead.
   */
  const applyPlace = useCallback((): boolean => {
    const p = placing.current;
    const el = scrollRef.current;
    const now = rowsRef.current;
    if (!p || !el) return false;
    if (now.length === 0) return true;
    if (placeUntil.current === 0) placeUntil.current = performance.now() + PLACE_MS;
    const row = placeRow(p, now);
    const start = row && measurements(v)[row.at]?.start;
    if (!row || start === undefined) {
      pin();
      setAtBottom(true);
      return false;
    }
    if (performance.now() > placeUntil.current) {
      placing.current = null;
      return false;
    }
    // Clamped, not pinned: the rows below are estimates too, and the list may yet grow under the place.
    const top = Math.min(placeTop(p, start, row.own), el.scrollHeight - el.clientHeight);
    if (Math.abs(el.scrollTop - top) >= 1) {
      el.scrollTop = top;
      syncOffset.current();
    }
    return true;
  }, [v, pin]);
  useEffect(() => {
    const el = scrollRef.current;
    if (!citable || !el) return;
    return registerTimeline(threadId, {
      scroller: el,
      showRow: (key, align = "center") => {
        const i = rowsRef.current.findIndex((r) => r.key === key);
        if (i < 0) return false;
        placing.current = null;
        if (align === "start") {
          pinned.current = false;
          held.current = null;
          v.scrollToIndex(i, { align: "start" });
          return true;
        }
        const node = el.querySelector(`[data-index="${String(i)}"]`);
        const box = el.getBoundingClientRect();
        const at = node?.getBoundingClientRect();
        // In view means clear of the composer floating over the list's bottom (bottomInset).
        if (at && at.top >= box.top && at.bottom <= box.bottom - insetRef.current) return true;
        pinned.current = false;
        held.current = null;
        v.scrollToIndex(i, { align: "center" });
        return true;
      },
      unpin: () => {
        placing.current = null;
        pinned.current = false;
      },
      unfold: unfoldRef.current ? (itemId) => unfoldRef.current?.(rowsRef.current, itemId) ?? false : undefined,
      rowKeys: () => rowsRef.current.map((r) => r.key),
      rowOf: (itemId) => holdingRef.current(rowsRef.current, itemId)?.key,
      rowStart: (index) => measurements(v)[index]?.start,
      topRow: () => v.getVirtualItemForOffset(el.scrollTop)?.index ?? 0,
    });
  }, [threadId, citable, v]);

  // The overlay's handle (the prompt rail): row offsets from the virtualizer, and a jump to
  // a row that unpins first, so following the bottom does not pull the list back.
  const listApi = useMemo<TimelineListApi>(
    () => ({
      scroller: () => scrollRef.current,
      rowStart: (index) => measurements(v)[index]?.start,
      scrollToRow: (index) => {
        if (index < 0 || index >= rowsRef.current.length) return;
        placing.current = null;
        pinned.current = false;
        held.current = null;
        v.scrollToIndex(index, { align: "start" });
      },
    }),
    [v],
  );

  // A pane switching drafts can return to a row without remounting the list.
  // Reuse the ordinary place restoration while the new width and dock settle.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!bridge || !el) return;
    bridge.navigation = {
      capture: () => {
        const row = v.getVirtualItemForOffset(el.scrollTop);
        if (pinned.current || !row || el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK) return null;
        return { key: String(row.key), offset: row.start - el.scrollTop };
      },
      restore: (position) => {
        const rows = rowsRef.current;
        const index = position ? rows.findIndex((r) => r.key === position.key) : -1;
        if (position && index < 0) return false;
        held.current = null;
        userInput.current = -Infinity;
        setSpacer(0);
        if (position) {
          pinned.current = false;
          placing.current = { rows, index, offset: position.offset };
          // captureAnchor pauses during placement. Do not leave the preceding
          // draft's anchor in charge of the next rows change.
          anchor.current = placing.current;
          placeUntil.current = 0;
          applyPlace();
        } else {
          pin();
          toBottom();
        }
        setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK);
        noteScroll();
        return true;
      },
    };
    return () => { bridge.navigation = undefined; };
  }, [bridge, v, pin, toBottom, applyPlace, setSpacer, noteScroll]);

  // The composer row's Jump to bottom (bridge): the chip's own action, and when it shows.
  useLayoutEffect(() => {
    if (!bridge) return;
    bridge.setJump(() => {
      pin();
      setSpacer(0);
      toBottom();
    });
    return () => {
      bridge.setJump(null);
    };
  }, [bridge, pin, setSpacer, toBottom]);
  useLayoutEffect(() => {
    bridge?.setAway(!atBottom);
  }, [bridge, atBottom]);
  useLayoutEffect(
    () => () => {
      bridge?.setAway(false);
    },
    [bridge],
  );

  // After every render, before its paint: the rows a render brings are measured as they
  // mount, shorter or taller than their estimates, so the bottom (or the place the list was
  // left at) has moved. Scrolling there now, and telling the virtualizer (syncOffset), renders
  // the rows that belong in view in this same pass, again and again until nothing moves. Left
  // to the resize observer below, each step would be a painted frame: a list whose last rows
  // are short (folded turns, wake notes) opened with a gap above them that filled in after.
  // Only when the rows' height changed: a pinned list may sit a little above the bottom
  // (PIN_SLACK), and a render that moved nothing must leave it there.
  // The height this render gave the rows, not the virtualizer's total now: the rows it mounted
  // were measured in this commit (their refs), so the total already counts them while the DOM
  // does not until the next render, and a scroll to the bottom now would stop at the old one;
  // the next render, at the new height, would then see nothing change and paint the list short of its bottom.
  const height = v.getTotalSize();
  const settledHeight = useRef(-1);
  useLayoutEffect(() => {
    if (height !== settledHeight.current) {
      settledHeight.current = height;
      if (!applyPlace() && pinned.current && held.current === null) toBottom();
    }
    syncOffset.current();
  });
  // Follow the bottom while pinned: whenever the content's height changes (rows measured,
  // text streaming in, the composer growing), or the list's own (a quick terminal opening
  // under the pane, e.g. a code block's Run in terminal).
  useLayoutEffect(() => {
    const inner = innerRef.current;
    if (!inner) return;
    if (pinned.current) toBottom();
    noteScroll();
    const ro = new ResizeObserver(() => {
      if (!applyPlace() && !restoreHeld() && pinned.current) toBottom();
      noteScroll();
    });
    ro.observe(inner);
    if (scrollRef.current) ro.observe(scrollRef.current);
    return () => {
      ro.disconnect();
    };
  }, [toBottom, restoreHeld, noteScroll, applyPlace]);
  // Away from the bottom, the row at the top of the viewport (and how far it starts above
  // the viewport's top) is the anchor a change of rows keeps in place.
  // Kept as the list's place for its next mount (lib/timelinePlace.ts), except while the
  // place it was left at is still being put back: that one stands until it is.
  const captureAnchor = useCallback(() => {
    if (placing.current) return;
    const el = scrollRef.current;
    const vi = el ? v.getVirtualItemForOffset(el.scrollTop) : undefined;
    anchor.current = el && vi ? { index: vi.index, offset: vi.start - el.scrollTop, rows } : null;
    if (place !== undefined) keepTimelinePlace(place, pinned.current ? null : anchor.current);
  }, [v, rows, place]);

  // A header the user clicks (to fold or unfold its turn) and where it was on screen: the
  // next change of rows puts it back there, pinned or not (KeepRowContext).
  const kept = useRef<{ key: string; offset: number } | null>(null);
  const keepRow = useCallback(
    (key: string) => {
      const el = scrollRef.current;
      const m = measurements(v).find((x) => x.key === key);
      kept.current = el && m ? { key, offset: m.start - el.scrollTop } : null;
    },
    [v],
  );

  // Rows change (a turn folds when it ends pinned or when the list pins again, the user
  // folds one, rows arrive). A header the user just clicked stays where it was on screen:
  // its turn's work opens or closes below it, so the rows above it, and its start, do not
  // move; the list unpins unless the fold left too little below to keep the place (then it
  // sits at the bottom). Otherwise, pinned, the list follows the bottom. Scrolled up (a turn
  // that ends then stays open), the anchor row keeps its place; when it went away (an
  // explore row merging into a group) the nearest row before it that is still there takes
  // that place, so the viewport never jumps to an unrelated part of the conversation. When
  // that place is past the new bottom, the list pins again.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    const a = anchor.current;
    const k = kept.current;
    kept.current = null;
    const held = k && el ? measurements(v).find((x) => x.key === k.key) : undefined;
    if (k && el && held) {
      const top = held.start - k.offset;
      const max = el.scrollHeight - el.clientHeight;
      if (top >= max) pin();
      else pinned.current = false;
      el.scrollTop = Math.min(top, max);
      setAtBottom(max - el.scrollTop < PIN_SLACK);
    } else if (applyPlace()) {
      // The place the list was left at, on its first rows and while they are measured.
    } else if (!pinned.current && el && a && a.rows !== rows) {
      const row = placeRow(a, rows);
      const start = row && measurements(v)[row.at]?.start;
      if (row && start !== undefined) {
        // The anchor row itself keeps its offset; a row that takes its place starts at the
        // viewport's top (lib/timelinePlace placeTop).
        const top = placeTop(a, start, row.own);
        // Past the new bottom (the fold left too little below to keep the place): pin, so
        // the turn's answer ends up in view rather than wherever the clamp leaves it.
        if (top > el.scrollHeight - el.clientHeight) pin();
        else el.scrollTop = top;
      }
    }
    if (pinned.current) toBottom();
    else restoreHeld();
    captureAnchor();
    noteScroll();
  }, [rows, bottomInset, toBottom, restoreHeld, v, captureAnchor, pin, noteScroll, applyPlace]);

  return (
    <KeepRowContext.Provider value={keepRow}>
      <HoldTopContext.Provider value={holdTop}>
        <div
          ref={scrollRef}
          className="scroller min-h-0 flex-1 overflow-y-auto"
          data-testid="thread-timeline"
          data-at-bottom={atBottom || undefined}
          onWheel={(e) => {
            if (!inList(e)) return;
            markInput();
            // A wheel up that takes the list out of the pin's slack unpins it now, not when its scroll
            // lands: that is a frame or more later (later still on a busy Mac), and a follow of the
            // bottom in between (a row streaming in) would undo it, as would a scroll landing after
            // USER_SCROLL_MS, which reads as the layout's. One that stops in the slack pins it again.
            const el = e.currentTarget;
            const dy = wheelPixels(e.deltaY, e.deltaMode, el.clientHeight);
            if (!wheelLeavesBottom({ top: el.scrollTop, height: el.scrollHeight, client: el.clientHeight, dy, slack: PIN_SLACK }) || !(e.target instanceof Element) || !wheelMovesListUp(e.target, el)) return;
            pinned.current = false;
            // A wheel that moved nothing after all leaves the list following its bottom: WebKit drops one
            // whose handlers held the page too long. Its scroll comes in the frame after it when it comes.
            const seen = scrolls.current;
            const from = el.scrollTop;
            requestAnimationFrame(() => {
              requestAnimationFrame(() => {
                if (scrolls.current !== seen || pinned.current || !el.isConnected || el.scrollTop !== from) return;
                pin();
                toBottom();
              });
            });
          }}
          onTouchMove={(e) => {
            if (inList(e)) markInput();
          }}
          onKeyDown={(e) => {
            if (inList(e) && SCROLL_KEYS.has(e.key)) markInput();
          }}
          onPointerDown={(e) => {
            if (!inList(e)) return;
            placing.current = null;
            const el = e.currentTarget;
            const from = el.scrollTop;
            const before = userInput.current;
            userInput.current = Infinity;
            const up = () => {
              // A press that moved the list (its scrollbar dragged, a selection scrolling it) is the
              // user's scroll until a moment after; a click that did not (a row's button, Run in
              // terminal narrowing the pane) leaves the layout's scrolls to the layout.
              userInput.current = Math.abs(el.scrollTop - from) >= 1 ? performance.now() : before;
              window.removeEventListener("pointerup", up);
              window.removeEventListener("pointercancel", up);
            };
            window.addEventListener("pointerup", up);
            window.addEventListener("pointercancel", up);
          }}
          onScroll={(e) => {
            scrolls.current++;
            const el = e.currentTarget;
            // The user's own scroll ends a hold; one nobody asked for (the browser clamping a
            // list a held card shrank) is put back. A scroll with the pointer over a page's
            // frame may be theirs with no input here: the frame's document had the wheel.
            const prev = seen.current;
            noteScroll();
            const theirs =
              scrollIntent({ input: performance.now() - userInput.current < USER_SCROLL_MS, overFrame: el.querySelector(HOVERED_FRAME) !== null, prev, now: seen.current }) === "user";
            if (theirs) {
              held.current = null;
              placing.current = null;
            } else if (applyPlace() || restoreHeld()) {
              captureAnchor();
              noteScroll();
              return;
            }
            const bottom = el.scrollHeight - el.scrollTop - el.clientHeight < PIN_SLACK;
            if (bottom) pin();
            else if (theirs) pinned.current = false;
            else if (pinned.current) toBottom();
            // Always, not when it differs from `atBottom`: two scrolls can land before a render,
            // and the second would compare with the state the first has already replaced.
            // A pinned list that is not there yet was just sent there (toBottom above): no chip for that moment.
            setAtBottom(bottom || pinned.current);
            captureAnchor();
            noteScroll();
          }}
        >
          <div ref={innerRef} className="col" role="log" aria-label="Conversation" style={{ position: "relative", height }} {...activityHandlers}>
            {stick && <StickTrack v={v} stick={stick} inset={inset} />}
            {v.getVirtualItems().map((vi) => {
              const row = rows[vi.index];
              if (!row) return null;
              // The last row of a turn before the next one gets the space between turns.
              const next = rows[vi.index + 1];
              // Not the setup's row: it takes no height until its lines show, and a space there would move the message below.
              // A card and the other threads' lines under it are one block: after a turn's end, the space goes above the first of them (under a turn's header they are inside the turn).
              const block = (t: string | undefined) => t === "workers" || t === "peer";
              const turnEnd = row.type !== "user" && row.type !== "system" && row.type !== "setup" && (next?.type === "user" || next?.type === "system" || (block(next?.type) && row.type === "gutter"));
              return (
                <div
                  key={vi.key}
                  data-index={vi.index}
                  data-row-type={row.type}
                  data-turn-end={turnEnd || undefined}
                  data-turn={turnOf?.[vi.index] || undefined}
                  ref={v.measureElement}
                  style={{ position: "absolute", top: 0, left: inset, right: inset, transform: `translateY(${String(vi.start)}px)` }}
                >
                  <RowBoundary threadId={threadId} row={row}>
                    <TurnActivityContext.Provider value={tracksTurns ? activity : null}>
                      <FoldInPlaceContext.Provider value={foldInPlace}>{renderRow(row)}</FoldInPlaceContext.Provider>
                    </TurnActivityContext.Provider>
                  </RowBoundary>
                </div>
              );
            })}
          </div>
          <div ref={spacerRef} aria-hidden data-testid="thread-timeline-spacer" style={{ height: 0 }} />
        </div>
        {/* Outside the scroller: it floats over the list's bottom, just above the composer. */}
        {!bridge && (
          <button
            type="button"
            className="jump-bottom"
            data-testid="thread-jump-bottom"
            data-shown={!atBottom || undefined}
            aria-hidden={atBottom || undefined}
            tabIndex={atBottom ? -1 : undefined}
            style={{ bottom: Math.max(bottomInset - 20, 12) }}
            onMouseDown={(e) => {
              e.preventDefault();
            }}
            onClick={() => {
              pin();
              setSpacer(0);
              toBottom();
            }}
          >
            <ArrowDown aria-hidden />
            Jump to bottom
          </button>
        )}
        {overlay?.({ list: listApi, rows, bottomInset })}
      </HoldTopContext.Provider>
    </KeepRowContext.Provider>
  );
}
