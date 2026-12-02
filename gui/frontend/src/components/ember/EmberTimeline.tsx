import { createContext, memo, useCallback, useContext, useLayoutEffect, useMemo, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { ChevronRight, GitBranch, RotateCcw, SquareKanban } from "lucide-react";
import type { ThreadItemView } from "@/api/thread";
import { StatusCircle } from "@/components/status/StatusCircle";
import { ThreadMarkdown } from "@/components/thread/Code";
import { KeepRowContext, TextMarkdownContext, useThreadCtx } from "@/components/thread/context";
import { GutterCopy } from "@/components/thread/GutterCopy";
import { TimelineRowView } from "@/components/thread/rows";
import { Shimmer } from "@/components/thread/Shimmer";
import { PromptRail } from "@/components/thread/PromptRail";
import { TimelineList, type TimelineOverlay } from "@/components/thread/Timeline";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { useTurnActive } from "@/components/thread/turnActivity";
import { Tip } from "@/components/ui/tooltip";
import { useNow, useNowSelect } from "@/lib/clock";
import { formatDuration, type DurationUnits } from "@/lib/duration";
import { buildEmberRows, clockTime, restartCuts, splitTaskLinks, workSummary, type EmberRow, type EmberRows, type RestartRow } from "@/lib/ember";
import { sentTime } from "@/lib/format";
import { canonicalModelName } from "@/lib/models";
import { buildTurns, decodeTimelineKey, foldingTurn, turnCostLabel, type TimelineRow } from "@/lib/threadTimeline";
import { tookText } from "@/lib/toolSummary";
import { useCopied } from "@/lib/useCopied";
import { cn } from "@/lib/utils";
import { useLinkBranch, useLinkMeta, useLinkTitle, useLinkWaiting } from "@/stores/ember";
import { openEmberBoard } from "@/stores/emberPanel";
import { useModelChoices } from "@/stores/settings";
import { getThreadItems, setTurnFolded, structOf, useDeferredTurns, useThreadItem, useThreadStore, useTimelineKeys, useTurnFolds } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";

/*
 * Ember's chat draws a thread's rows (lib/ember buildEmberRows builds them with the thread's
 * builders) with the thread's row views, except three of its own: the turn's header (the
 * thread's, plus Ember's summary of the work), its gutter (the thread's, with no Fork from
 * here) and the restart line. The header and the gutter mirror rows.tsx HeaderRow and
 * GutterRow by hand (docs/notes/ember-thread-parity.md): a change to those belongs here too.
 */

/** A ticking or whole-second time: "12s", "1m 4s", "1h 5m" (rows.tsx's). */
const ELAPSED: DurationUnits = { hours: true, minutes: true, seconds: true };

/**
 * The turn ends where the app's restart cut Ember's turn (lib/ember restartCuts), as
 * "<id> <restart ms>" strings (a shallow-compared list), Ember's status still being the
 * cut ("error", "interrupted") standing in for the marks a later message brings.
 */
function useRestartCuts(threadId: string): string[] {
  const cutNow = useThreadsStore((s) => {
    const t = s.byId[threadId];
    return t?.status === "error" && t.statusReason === "interrupted";
  });
  return useThreadStore(useShallow((s) => [...restartCuts(s.logs[threadId], cutNow)].map(([id, at]) => `${id} ${at === null ? "" : String(at)}`)));
}

/** The chat's rows (lib/ember buildEmberRows) from the items' structure; text deltas do not rebuild them. */
function useEmberRows(threadId: string, working: boolean, strips: boolean): EmberRows {
  const keys = useTimelineKeys(threadId);
  const folds = useTurnFolds(threadId);
  const deferred = useDeferredTurns(threadId);
  const showWork = useUiStore((s) => s.emberShowWork);
  const cutList = useRestartCuts(threadId);
  return useMemo(() => {
    const cuts = new Map(
      cutList.map((c) => {
        const [id = "", at = ""] = c.split(" ");
        return [id, at === "" ? null : Number(at)] as const;
      }),
    );
    return buildEmberRows(keys.map(decodeTimelineKey), { self: threadId, fold: (k) => folds[k], showWork, deferred: (e) => deferred[e] === true, working, strips, cuts });
  }, [keys, threadId, folds, showWork, deferred, working, strips, cutList]);
}

/** What Ember's own rows read beside their row: each header's items (its summary's), and the gutters that end a turn a wake opens. */
interface EmberRowsInfo {
  stretches: ReadonlyMap<string, readonly string[]>;
  /** Gutters with a header next (a turn a wake opened, with no message row): they carry the space between turns. */
  breaks: ReadonlySet<string>;
}

const EmberRowsContext = createContext<EmberRowsInfo>({ stretches: new Map(), breaks: new Set() });

/** A thread's name (a worker Ember sent a change to), from the thread list; "" when unknown. */
function threadName(id: string): string {
  return useThreadsStore.getState().byId[id]?.name ?? "";
}

/** A first guess of a row's height before it is measured (Timeline.tsx's estimate, for the rows Ember has). */
function estimate(r: EmberRow | undefined): number {
  switch (r?.type) {
    case "user":
      return 72;
    case "steer":
    case "text":
      return 64;
    case "system":
      return 46;
    case "html":
      return r.later ? 26 : 470;
    case "theme":
      return 132;
    case "restart":
      return 28;
    default:
      return 26;
  }
}

function renderRow(row: EmberRow) {
  switch (row.type) {
    case "header":
      return <EmberHeaderRow row={row} />;
    case "gutter":
      return <EmberGutterRow row={row} />;
    case "restart":
      return <RestartRowView row={row} />;
    default:
      return <TimelineRowView row={row} />;
  }
}

/**
 * Unfolds the turn whose fold hides an item, for the find bar and the cite layer's Go to
 * source; false when no fold hides it. Read from the items, not the rows on screen, so it
 * holds right after a fold changed in the same tick (Timeline.tsx unfoldTurnOf's, copied).
 */
function unfoldTurnOf(threadId: string): (rows: readonly EmberRow[], itemId: string) => boolean {
  return (_rows, itemId) => {
    const turn = foldingTurn(buildTurns(getThreadItems(threadId).map(structOf)), itemId);
    if (turn === "") return false;
    setTurnFolded(threadId, turn, false);
    return true;
  };
}

const NO_IDS: readonly string[] = [];

/**
 * The live header's message, the start of the turn's elapsed time, for the row above the
 * composer (Timeline.tsx's, copied): "" with no live turn.
 */
function liveSince(rows: readonly EmberRow[]): string {
  const live = rows.find((r) => r.type === "header" && r.live);
  return live?.type === "header" ? live.since : "";
}

/**
 * The thread's prompt rail over Ember's rows (Timeline.tsx's overlay, copied). The rail reads
 * only the `user` rows (and their index, for the row's offset); a restart line is no
 * TimelineRow but is never one of those, so Ember's rows stand in for the thread's as they are.
 * A turn a wake opened has no user row, so no tick: the rail lists what the user wrote and
 * what other threads sent (a From row).
 */
function railRows(rows: readonly EmberRow[]): readonly TimelineRow[] {
  return rows as readonly TimelineRow[];
}

/**
 * Ember's conversation (docs/notes/ember-thread-parity.md): its turns read as a thread's
 * ("Worked for" folds, the live header and strips, the gutter, steers and queued messages,
 * the thread's user bubbles), drawn by the thread's list and row views, with Ember's quirks:
 * its rows (lib/ember buildEmberRows), each header's summary of the work, no Fork from here,
 * and its task links as pointer lines (TextMarkdownContext). It is its thread's only body
 * (ThreadPane routes Ember's thread here, never to ThreadBody), so it is the one list the
 * cite layer finds for the thread.
 */
export function EmberTimeline({
  threadId,
  working,
  strips,
  bottomInset,
  bridge,
  pinnedLayer,
}: {
  threadId: string;
  working: boolean;
  strips: boolean;
  bottomInset: number;
  /** The row above the composer (ComposerRow): Jump to bottom is its, and it is told the live turn's message; the list draws no chip. */
  bridge?: TimelineBridge | undefined;
  pinnedLayer?: ReactNode;
}) {
  const { rows, turnOf, stretches } = useEmberRows(threadId, working, strips);
  const unfold = useMemo(() => unfoldTurnOf(threadId), [threadId]);
  const overlay = useCallback(
    (o: TimelineOverlay<EmberRow>) => <PromptRail threadId={threadId} list={o.list} rows={railRows(o.rows)} bottomInset={o.bottomInset} />,
    [threadId],
  );
  // The live header's message, told to the row for its Working time (Timeline.tsx's, copied).
  const since = useMemo(() => liveSince(rows), [rows]);
  useLayoutEffect(() => {
    bridge?.setSince(since);
  }, [bridge, since]);
  useLayoutEffect(
    () => () => {
      bridge?.setSince("");
    },
    [bridge],
  );
  const info = useMemo<EmberRowsInfo>(() => {
    const breaks = new Set<string>();
    rows.forEach((r, i) => {
      if (r.type === "gutter" && rows[i + 1]?.type === "header") breaks.add(r.key);
    });
    return { stretches, breaks };
  }, [rows, stretches]);
  return (
    <EmberRowsContext.Provider value={info}>
      <TextMarkdownContext.Provider value={emberMarkdown}>
        <TimelineList
          threadId={threadId}
          rows={rows}
          bottomInset={bottomInset}
          renderRow={renderRow}
          estimateRow={estimate}
          turns
          turnOf={turnOf}
          place={threadId}
          unfold={unfold}
          overlay={overlay}
          pinnedLayer={pinnedLayer}
          bridge={bridge}
        />
      </TextMarkdownContext.Provider>
    </EmberRowsContext.Provider>
  );
}

function emberMarkdown(text: string) {
  return <EmberMarkdown text={text} />;
}

/** Ember's text as markdown, its task links (alone on their line) as pointer lines. */
export function EmberMarkdown({ text }: { text: string }) {
  const parts = useMemo(() => splitTaskLinks(text), [text]);
  return parts.map((p, i) => (p.kind === "md" ? <ThreadMarkdown key={i}>{p.text}</ThreadMarkdown> : <TaskPointer key={i} id={p.id} name={p.title} />));
}

// ---------- the turn's header and gutter (rows.tsx HeaderRow and GutterRow, mirrored) ----------

type ItemLog = { byId: Readonly<Record<string, ThreadItemView>> } | undefined;

/** The items, as the thread's Watch has them. */
function runItems(log: ItemLog, ids: readonly string[]): ThreadItemView[] {
  if (!log) return [];
  return ids.flatMap((id) => {
    const it = log.byId[id];
    return it ? [it] : [];
  });
}

/**
 * When a turn's work started (epoch ms): its opening message's time (`since`, the header's);
 * null when unknown or `on` is false (rows.tsx useTurnStart, without the setup Ember never has).
 */
function useTurnStart(threadId: string, since: string, on: boolean): number | null {
  return useThreadStore((s) => (on && since ? (s.logs[threadId]?.byId[since]?.createdAtMs ?? null) : null));
}

/** A stretch's length ("3m 10s", "0s" under 50ms); "" when unknown (rows.tsx spanText). */
function spanText(ms: number | null): string {
  return ms === null ? "" : tookText(Math.max(0, ms)) || "0s";
}

function stepsLabel(steps: number): string {
  return `${String(steps)} ${steps === 1 ? "step" : "steps"}`;
}

/** A header's or gutter's words with a "·" between them; the first one red when `red` (rows.tsx Parts). */
function Parts({ parts, red }: { parts: readonly string[]; red?: boolean }) {
  return parts.map((p, i) => (
    <span key={i} className="contents">
      {i > 0 && <span className="sep">·</span>}
      <span className={red && i === 0 ? "t-red" : undefined}>{p}</span>
    </span>
  ));
}

/**
 * What a turn's work was, in Ember's words (lib/ember workSummary: "wake from Notes, read 5
 * files, created 2 threads, updated the board"), after its header's own words, cut to the
 * line's width.
 */
const HeaderSummary = memo(function HeaderSummary({ ids }: { ids: readonly string[] }) {
  const { threadId } = useThreadCtx();
  const summary = useThreadStore((s) => workSummary(runItems(s.logs[threadId], ids), threadName));
  if (!summary) return null;
  return (
    <>
      <span className="sep">·</span>
      <span className="min-w-0 truncate" data-testid="ember-work-summary">
        {summary}
      </span>
    </>
  );
});

/**
 * A turn's header (rows.tsx HeaderRow and TurnHead, mirrored): finished, "Worked for 4m 8s"
 * ("Interrupted after 40s", "Failed after 3s" in red; "Worked for" / "Continued for" over the
 * stretches of a turn split at steers) behind a chevron that folds the turn's work, keeping
 * its place on screen; plain with nothing to fold. Live, the working circle, "Working"
 * shimmering, the steps so far and the time since the turn's message. Then Ember's summary
 * of the work (HeaderSummary). One element for both forms, so the live line turns into the
 * finished one in place.
 */
const EmberHeaderRow = memo(function EmberHeaderRow({ row }: { row: Extract<TimelineRow, { type: "header" }> }) {
  const { threadId } = useThreadCtx();
  const keep = useContext(KeepRowContext);
  const ids = useContext(EmberRowsContext).stretches.get(row.key) ?? NO_IDS;
  const { live, seg } = row;
  const it = useThreadItem(threadId, row.id);
  const start = useTurnStart(threadId, row.since, live || seg !== undefined);
  // A finished turn's header is fixed: only the live one ticks.
  const now = useNowSelect(1000, (n) => (live ? n : 0));
  const from = seg?.from ?? start;
  const summary = <HeaderSummary ids={ids} />;
  if (live) {
    const parts = ["Working"];
    if (row.steps > 0) parts.push(stepsLabel(row.steps));
    if (from !== null) parts.push(formatDuration(now - from, ELAPSED));
    return (
      <div className="thead" data-testid="thread-turn-header" data-live>
        <span className="line max-w-full text-caption" data-testid="thread-working">
          <span className="ico">
            <StatusCircle tone="working" aria-hidden />
          </span>
          {parts.map((p, i) => (
            <span key={i} className="contents">
              {i > 0 && <span className="sep">·</span>}
              {i === 0 ? <Shimmer>{p}</Shimmer> : <span className="tabular-nums">{p}</span>}
            </span>
          ))}
          {summary}
        </span>
      </div>
    );
  }
  const end = it?.kind === "turnEnd" ? it : undefined;
  let parts: string[];
  let red = false;
  if (seg && seg.to !== null) {
    // A stretch before a steer: it ended when Claude read the steer.
    const took = spanText(from === null ? null : seg.to - from);
    const what = seg.index === 0 ? "Worked" : "Continued";
    parts = [took ? `${what} for ${took}` : what];
  } else {
    if (!end) return null;
    const took = seg ? spanText(seg.from === null || end.createdAtMs === null ? null : end.createdAtMs - seg.from) : tookText(end.durationMs);
    const failedAs = end.subtype && end.subtype !== "success" ? ` (${end.subtype.replace(/_/g, " ")})` : "";
    const what = end.interrupted ? "Interrupted" : end.isError ? `Failed${failedAs}` : seg ? "Continued" : "Worked";
    parts = [took ? `${what}${end.interrupted || end.isError ? " after" : " for"} ${took}` : what];
    red = end.isError;
  }
  return (
    <div className="thead" data-testid="thread-turn-header" data-folded={row.folded || undefined}>
      {row.foldable ? (
        <button
          type="button"
          className="fold max-w-full text-caption"
          aria-expanded={!row.folded}
          aria-label={`${row.folded ? "Show" : "Hide"} this turn's work`}
          onClick={() => {
            keep(row.key);
            setTurnFolded(threadId, seg?.fold ?? row.turn, !row.folded);
          }}
        >
          <span className="ico">
            <ChevronRight aria-hidden />
          </span>
          <Parts parts={parts} red={red} />
          {summary}
        </button>
      ) : (
        <span className="line max-w-full text-caption" data-testid="thread-turn-header-line">
          <Parts parts={parts} red={red} />
          {summary}
        </span>
      )}
    </div>
  );
});

/** The text of a thread's text items (`ids` joined by "\n"), joined by blank lines: what Copy reply copies (rows.tsx replyText). */
function replyText(threadId: string, ids: string): string {
  const want = new Set(ids.split("\n"));
  return getThreadItems(threadId)
    .flatMap((x) => (want.has(x.id) && x.kind === "text" && !x.apiError ? [x.text] : []))
    .join("\n\n");
}

/**
 * A finished turn's gutter (rows.tsx GutterRow, mirrored, docs/notes/turn-gutter.md): Copy
 * reply, then its steps, cost, model and the time it ended; no Fork from here (Ember's
 * thread is never forked). Always laid out at its fixed height; its contents show at rest
 * on the latest turn, on an older one while it is hovered or has the keyboard, and while
 * Copy shows its check. Before a turn a wake opened it carries the space between turns.
 */
const EmberGutterRow = memo(function EmberGutterRow({ row }: { row: Extract<TimelineRow, { type: "gutter" }> }) {
  const { threadId } = useThreadCtx();
  const it = useThreadItem(threadId, row.id);
  const active = useTurnActive(row.turn);
  const models = useModelChoices();
  const { copied, copy } = useCopied();
  const brk = useContext(EmberRowsContext).breaks.has(row.key);
  const shown = row.latest || active || copied;
  const end = it?.kind === "turnEnd" ? it : undefined;
  const info: string[] = [];
  // A turn split at steers: its headers say each stretch, the gutter the whole (docs/notes/steer-segments.md).
  const total = row.split && end ? tookText(end.durationMs) : "";
  if (total) info.push(`${total} total`);
  if (row.steps > 0) info.push(stepsLabel(row.steps));
  const cost = end ? turnCostLabel(end.turnCostUsd) : "";
  if (cost) info.push(cost);
  if (end?.model) info.push(canonicalModelName(models, end.model));
  const at = sentTime(end?.createdAtMs ?? null);
  if (at) info.push(at);
  return (
    <div data-turn-end={brk || undefined}>
      <div className="tgut text-caption" data-testid="thread-turn-gutter" data-shown={shown || undefined}>
        <div className="in">
          {row.reply && <GutterCopy label="Copy reply" copied={copied} copy={copy} text={() => replyText(threadId, row.reply)} testId="thread-copy-reply" />}
          {info.length > 0 && (
            <span className="info">
              <Parts parts={info} />
            </span>
          )}
        </div>
      </div>
    </div>
  );
});

/**
 * A task link Ember wrote (`[Title](cf-task://t-…)`, alone on its line) as a pointer line:
 * a board glyph, the task's title on the board now (Ember may have renamed it; the link's
 * text while the board does not have it), and where the task is ("in progress · 3 pieces
 * · 2 working", "needs you" in amber while a worker waits on the user, a done task's
 * branch), live. A click opens the Board panel at that task.
 */
export function TaskPointer({ id, name }: { id: string; name: string }) {
  const meta = useLinkMeta(id);
  const waiting = useLinkWaiting(id);
  const title = useLinkTitle(id) || name;
  const branch = useLinkBranch(id);
  // The row says what it is (a board glyph and the task); a tooltip only shows a cut title or branch.
  return (
    <button
      type="button"
      className="my-1.5 flex max-w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md text-left text-body-sm text-cf-text-muted outline-none hover:text-cf-text focus-visible:ring-2 focus-visible:ring-cf-focus/50"
      data-testid="ember-task-link"
      data-task={id}
      onClick={() => {
        openEmberBoard(id);
      }}
    >
      <SquareKanban className="size-3.5 shrink-0 opacity-80" aria-hidden data-testid="ember-task-link-glyph" />
      <Tip label={title} whenTruncated>
        <span className="truncate font-medium text-cf-text" data-testid="ember-task-link-title">
          {title}
        </span>
      </Tip>
      {meta && (
        <span className={cn("shrink-0 truncate", waiting && "text-cf-warning-text")} data-testid="ember-task-link-meta">
          · {meta}
        </span>
      )}
      {branch && (
        <span className="flex min-w-0 shrink items-center gap-1" data-testid="ember-task-link-branch">
          <span aria-hidden>·</span>
          <GitBranch className="size-3 shrink-0" aria-hidden />
          <Tip label={branch} whenTruncated>
            <span className="truncate font-mono">{branch}</span>
          </Tip>
        </span>
      )}
    </button>
  );
}

/**
 * Where the app's restart cut Ember's turn (lib/ember emberRows): "Code Foundry restarted at 01:26
 * while Ember was working", a muted line at the cut turn's end, above its gutter.
 */
const RestartRowView = memo(function RestartRowView({ row }: { row: RestartRow }) {
  const now = useNow(60_000);
  const at = row.atMs === null ? "" : ` at ${clockTime(row.atMs, now)}`;
  return (
    <div className="flex min-w-0 items-center gap-1.5 py-1 text-caption text-cf-text-muted" data-testid="ember-restart" role="note">
      <RotateCcw className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">
        Code Foundry restarted{at} while Ember was working
      </span>
    </div>
  );
});
