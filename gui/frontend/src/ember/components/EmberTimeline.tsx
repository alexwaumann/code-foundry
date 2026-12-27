import { createContext, memo, use, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowDown, ArrowUp, CircleAlert, Focus, GitBranch, Layers2, RotateCcw, SquareKanban } from "lucide-react";
import { ThreadMarkdown } from "@/components/thread/Code";
import { TextMarkdownContext, useThreadCtx } from "@/components/thread/context";
import { TimelineRowView } from "@/components/thread/rows";
import { PromptRail } from "@/components/thread/PromptRail";
import { TimelineList, type TimelineOverlay } from "@/components/thread/Timeline";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { Tip } from "@/components/ui/tooltip";
import { isPageAttended, onPageStateChange } from "@/api/stream";
import { useNow } from "@/lib/clock";
import { buildEmberRows, clockTime, restartCuts, splitTaskLinks, type RestartRow } from "@/ember/lib/ember";
import { bubbleLayout, speakerOf, type BubbleLayout } from "@/ember/lib/emberBubbles";
import { buildEmberConversation, conversationItem, finishedTimes, type ConversationRow, type EmberConversation, type ResultLinks } from "@/ember/lib/emberConversation";
import { withFollowUps } from "@/ember/lib/emberFollowUpJournal";
import { insertSince, sinceMove, SINCE_ROW_KEY, type SinceRows } from "@/ember/lib/emberSince";
import { sentTime } from "@/lib/format";
import { decodeTimelineKey, type TimelineRow } from "@/lib/threadTimeline";
import { cn } from "@/lib/utils";
import { getTimeline } from "@/stores/cite";
import { useEmberStore, useLinkBranch, useLinkMeta, useLinkTitle, useLinkWaiting } from "@/ember/stores/ember";
import { openEmberBoard } from "@/ember/stores/emberPanel";
import { useEmberSince, type EmberSince } from "@/ember/stores/emberSince";
import { useThreadItem, useThreadStore, useTimelineKeys } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { EmberJournalReceipt } from "./EmberJournalReceipt";
import { EmberLive } from "./EmberLive";
import { EmberResult } from "./EmberResult";
import { EmberReviewHost } from "./EmberReview";
import { ReplyToMessage } from "./EmberReply";
import { EmberReviews } from "./EmberReviewActions";
import { EmberSinceLine } from "./EmberVisit";
import { jumpToRequestItem } from "./requestJump";
import { useEmberSelected } from "./useEmberSelected";
import "./ember-journal.css";

/**
 * The turn ends where the app's restart cut Ember's turn (ember/lib/ember restartCuts), as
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

/** The chat's rows (ember/lib/ember buildEmberRows) from the items' structure; text deltas do not rebuild them. */
function useEmberConversation(threadId: string, working: boolean): EmberConversation {
  const keys = useTimelineKeys(threadId);
  const cutList = useRestartCuts(threadId);
  const timeline = useMemo(() => {
    const cuts = new Map(
      cutList.map((c) => {
        const [id = "", at = ""] = c.split(" ");
        return [id, at === "" ? null : Number(at)] as const;
      }),
    );
    return buildEmberRows(keys.map(decodeTimelineKey), { self: threadId, working, cuts });
  }, [keys, threadId, working, cutList]);
  const followUps = useEmberStore((s) => s.board && "status" in s.board && s.board.status.threadId === threadId ? s.board.followUps : undefined);
  const proposals = useEmberStore((s) => s.board && "status" in s.board && s.board.status.threadId === threadId ? s.board.followUpProposals : undefined);
  const receipts = !!(followUps?.length || proposals?.length);
  const items = useThreadStore(
    useShallow((s) => {
      const log = s.logs[threadId];
      if (!log) return [];
      return log.order.flatMap((id) => {
        const it = log.byId[id];
        return it && (conversationItem(it) || (receipts && (it.kind === "user" || (it.kind === "text" && !it.streaming)))) ? [it] : [];
      });
    }),
  );
  // Worker activity, reports, titles and outcomes are read by the mounted result rows.
  const parents = useEmberStore(
    useShallow(({ board }) => {
      const tasks = board && "status" in board && board.status.threadId === threadId ? board.tasks : [];
      return new Map(tasks.map((t) => [t.id, t.parentId]));
    }),
  );
  const anchors = useEmberStore(
    useShallow(({ board }) => {
      const requests = board && "status" in board && board.status.threadId === threadId ? board.requests : undefined;
      return new Map(requests?.flatMap((r) => r.taskIds.map((id) => [id, r.itemId] as const)));
    }),
  );
  // When each family last finished or was blocked: the next reply naming it delivers its card.
  const finished = useEmberStore(
    useShallow(({ board }) => finishedTimes(board && "status" in board && board.status.threadId === threadId ? board.tasks : [])),
  );
  return useMemo(() => withFollowUps(buildEmberConversation(timeline, items, parents, anchors, finished), items, followUps ?? [], proposals ?? []),
    [timeline, items, parents, anchors, finished, followUps, proposals]);
}

/** Each message's place in its group of bubbles (ember/lib/emberBubbles), by row key. */
const Bubbles = createContext<ReadonlyMap<string, BubbleLayout>>(new Map());

/** The messages' times (they never change once written) and so their groups. */
function useBubbles(threadId: string, rows: readonly ConversationRow[]): ReadonlyMap<string, BubbleLayout> {
  const times = useThreadStore(
    useShallow((s) => {
      const log = s.logs[threadId];
      return rows.map((r) => (speakerOf(r) && "id" in r ? log?.byId[r.id]?.createdAtMs ?? null : null));
    }),
  );
  return useMemo(() => bubbleLayout(rows, new Map(rows.map((r, i) => [r.key, times[i] ?? null]))), [rows, times]);
}

/** A scroll input this recent is the user still scrolling (Timeline.tsx's USER_SCROLL_MS). */
const SCROLLING_MS = 400;

/**
 * Whether the user is at the chat's list now: scrolling it (a wheel, touch or scroll key
 * a moment ago, or a press held on it, its scrollbar) or with text selected in it.
 */
function useUserAtList(threadId: string): (el: Element) => boolean {
  const last = useRef({ at: -Infinity, target: null as EventTarget | null, held: false });
  useEffect(() => {
    const input = (e: Event) => { last.current = { ...last.current, at: performance.now(), target: e.target }; };
    const down = (e: Event) => { last.current = { at: performance.now(), target: e.target, held: true }; };
    const up = () => { last.current = { ...last.current, at: performance.now(), held: false }; };
    const opts = { capture: true, passive: true };
    for (const name of ["wheel", "touchmove", "keydown"]) document.addEventListener(name, input, opts);
    document.addEventListener("pointerdown", down, opts);
    document.addEventListener("pointerup", up, opts);
    document.addEventListener("pointercancel", up, opts);
    return () => {
      for (const name of ["wheel", "touchmove", "keydown"]) document.removeEventListener(name, input, opts);
      document.removeEventListener("pointerdown", down, opts);
      document.removeEventListener("pointerup", up, opts);
      document.removeEventListener("pointercancel", up, opts);
    };
  }, [threadId]);
  return useCallback((el: Element) => {
    const { at, target, held } = last.current;
    const mine = target instanceof Node && el.contains(target);
    if (mine && (held || performance.now() - at < SCROLLING_MS)) return true;
    const sel = window.getSelection();
    return !!sel && !sel.isCollapsed && sel.rangeCount > 0 && el.contains(sel.getRangeAt(0).commonAncestorContainer);
  }, []);
}

/** How far under the list's top the line sits when the chat opens at it. */
const SINCE_TOP = 8;

/**
 * The conversation with this visit's "New since" line (ember/stores/emberSince) above the first
 * row that came after the user left. The chat opens at the line once, when it first shows:
 * at the line if what is new is taller than the view, else at the bottom.
 */
function useSinceLine(threadId: string, conversation: SinceRows, bottomInset: number, bridge: TimelineBridge | undefined): SinceRows {
  const since = useEmberSince(threadId);
  const { rows, turnOf } = conversation;
  const ids = useMemo(() => new Set(rows.flatMap((r) => (r.type !== "result" && r.type !== "live" && "id" in r ? [r.id] : []))), [rows]);
  // The first of the chat's items after the last turn end the user saw: null when there is none.
  const first = useThreadStore((s) => {
    const order = s.logs[threadId]?.order;
    if (!since || !order) return null;
    const after = since.after ? order.lastIndexOf(since.after) : -1;
    if (since.after && after < 0) return null;
    for (let i = after + 1; i < order.length; i++) {
      const id = order[i];
      if (id !== undefined && ids.has(id)) return id;
    }
    return null;
  });
  const withLine = useMemo(() => (since ? insertSince({ rows, turnOf }, (id) => id === first, since) : { rows, turnOf }), [rows, turnOf, since, first]);
  // Once per visit: a change of the summary (the interruptions setting) does not move the chat.
  const opened = useRef<EmberSince | null>(null);
  // Whether the user has left since the chat was mounted (another app, another thread): a line that
  // comes after is a return to a chat that stayed on screen, not its opening.
  const left = useRef(false);
  useEffect(() => onPageStateChange(() => { if (!isPageAttended()) left.current = true; }), []);
  const selected = useEmberSelected(threadId);
  useEffect(() => { if (!selected) left.current = true; }, [selected]);
  const busy = useUserAtList(threadId);
  useEffect(() => {
    if (!since || (opened.current?.after === since.after && opened.current.at === since.at)) return;
    // After the list has laid the line out.
    const frame = requestAnimationFrame(() => {
      const list = getTimeline(threadId);
      const index = list?.rowKeys().indexOf(SINCE_ROW_KEY) ?? -1;
      const start = index < 0 ? undefined : list?.rowStart(index);
      if (!list || start === undefined) return;
      opened.current = since;
      const opening = !left.current;
      const el = list.scroller;
      const move = sinceMove({
        opening,
        atBottom: bridge ? bridge.getJumpState() === "hidden" : el.scrollHeight - el.scrollTop - el.clientHeight < 2,
        busy: busy(el),
        newHeight: el.scrollHeight - bottomInset - start,
        view: el.clientHeight - bottomInset,
      });
      // The list's own way to a place (as Focus returns to one): it holds the line there while the
      // rows around it are measured. A scroll of its own would be undone by the next change of rows.
      // "stay": the list keeps the row at its top where it is, the line inserted above it or not.
      if (move === "bottom") bridge?.jump();
      else if (move === "line" && !bridge?.navigation?.restore({ key: SINCE_ROW_KEY, offset: SINCE_TOP })) list.showRow(SINCE_ROW_KEY, "start");
    });
    return () => { cancelAnimationFrame(frame); };
  }, [since, threadId, bridge, bottomInset, busy]);
  return withLine;
}

/** A first guess of a row's height before it is measured (Timeline.tsx's estimate, for the rows Ember has). */
function estimate(r: ConversationRow | undefined): number {
  switch (r?.type) {
    case "user":
      return r.request ? 120 : 80;
    case "proposal":
    case "followUp":
    case "result":
      return 132;
    case "steer":
    case "text":
      return 80;
    case "system":
      return 46;
    case "html":
      return r.page ? 36 : 180;
    case "theme":
      return 132;
    case "restart":
      return 28;
    case "live":
      return 12 + 28 * r.tasks.length;
    case "since":
      return 40;
    default:
      return 26;
  }
}

type Message = Extract<ConversationRow, { type: "user" | "steer" | "text" }>;

function FocusLink({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const title = useEmberStore(({ board }) => board?.status.threadId === threadId ? board.requests?.find((r) => r.itemId === id)?.title : undefined);
  const available = useThreadStore((s) => s.logs[threadId]?.byId[id]?.kind === "user");
  const label = title || "Original request";
  return (
    <button type="button" className="flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-caption-sm text-cf-warning-text hover:underline disabled:cursor-default"
      aria-label={available ? "Go to Focus request · " + label : "Focus · Request unavailable"} disabled={!available}
      onClick={() => { void jumpToRequestItem(threadId, id); }}>
      <Focus aria-hidden className="size-3 shrink-0" />
      <Tip label={label} whenTruncated><span className="truncate">Focus · {available ? label : "Request unavailable"}</span></Tip>
    </button>
  );
}

/**
 * A message as a chat bubble: the user's on the right, Ember's on the left (ember-journal.css),
 * with no byline. Who spoke and when stay in the accessible name; the time shows centred
 * above the first message after a pause. The thread's message renderers stay intact,
 * including their actions, find and citation targets.
 */
function JournalMessage({ row }: { row: Message }) {
  const { threadId } = useThreadCtx();
  const at = useThreadStore((s) => s.logs[threadId]?.byId[row.id]?.createdAtMs ?? null);
  const title = useEmberStore(({ board }) => row.request && board?.status.threadId === threadId && board.requests?.find((r) => r.itemId === row.id)?.title);
  const layout = use(Bubbles).get(row.key);
  const reply = row.type === "text";
  return (
    <>
      {layout?.time != null && (
        <div className="cf-ember-time text-caption-sm text-cf-text-muted tabular-nums" aria-hidden>
          <time dateTime={new Date(layout.time).toISOString()}>{sentTime(layout.time)}</time>
        </div>
      )}
      {title && <h3 className="flex min-w-0 items-center gap-2 pt-3 pb-1 text-label font-semibold text-cf-text">
        <Layers2 aria-hidden className="size-3.5 shrink-0 text-cf-text-muted" />
        <Tip label={title} whenTruncated><span className="truncate">{title}</span></Tip>
        <span className="h-px min-w-3 flex-1 bg-cf-divider" />
      </h3>}
      <div className="cf-ember-entry text-body" data-speaker={reply ? "ember" : "you"} data-request={row.request || undefined}
        data-start={layout?.start || undefined} data-tail={layout?.tail || undefined}>
        <span className="sr-only" data-testid="ember-speaker">{reply ? "Ember" : "You"}{at !== null && <>, <time dateTime={new Date(at).toISOString()}>{sentTime(at)}</time></>}</span>
        {reply ? (
          <div className="cf-ember-line">
            {row.links ? <LinkedReply row={row} /> : <TimelineRowView row={row} />}
            <span className="cf-ember-acts u-meta"><ReplyToMessage threadId={threadId} itemId={row.id} text="" /></span>
          </div>
        ) : <TimelineRowView row={row} />}
        {row.focusId && <div className="cf-ember-under flex min-w-0"><FocusLink id={row.focusId} /></div>}
      </div>
    </>
  );
}

function Failure({ id }: { id: string }) {
  const { threadId } = useThreadCtx();
  const end = useThreadItem(threadId, id);
  if (end?.kind !== "turnEnd") return null;
  const cause = end.subtype && end.subtype !== "success" ? " · " + end.subtype.replaceAll("_", " ") : "";
  return (
    <div role="note" className="mb-3 flex items-start gap-1.5 pl-6 text-caption text-cf-error-text">
      <CircleAlert aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="selectable wrap-anywhere whitespace-pre-wrap">
        {end.interrupted ? "Interrupted" : "Failed" + cause}
        {end.errors.map((error, i) => <span key={i} className="block">{error}</span>)}
      </span>
    </div>
  );
}

function renderRow(row: ConversationRow) {
  switch (row.type) {
    case "since":
      return <EmberSinceLine at={row.at} work={row.work} />;
    case "proposal":
    case "followUp":
      return <EmberJournalReceipt row={row} />;
    case "result":
      return <EmberResult taskId={row.taskId} rowKey={row.key} itemId={row.itemId} />;
    case "live":
      return <EmberLive row={row} />;
    case "text":
      return <JournalMessage row={row} />;
    case "user":
    case "steer":
      return row.from ? <TimelineRowView row={row} /> : <JournalMessage row={row} />;
    case "failure":
      return <Failure id={row.id} />;
    case "restart":
      return <RestartRowView row={row} />;
    default:
      return <TimelineRowView row={row} />;
  }
}

/**
 * The thread's prompt rail over Ember's rows (Timeline.tsx's overlay, copied). The rail reads
 * only the `user` rows (and their index, for the row's offset); a restart line is no
 * TimelineRow but is never one of those, so Ember's rows stand in for the thread's as they are.
 * A turn a wake opened has no user row, so no tick: the rail lists what the user wrote and
 * what other threads sent (a From row).
 */
function railRows(rows: readonly ConversationRow[]): readonly TimelineRow[] {
  return rows as readonly TimelineRow[];
}

/**
 * One virtualized log: the text items keep their keys and the thread's rich rendering,
 * citation and find targets. Result rows belong to Ember and never enter the transcript.
 */
export function EmberTimeline({
  threadId,
  working,
  bottomInset,
  bridge,
}: {
  threadId: string;
  working: boolean;
  strips: boolean;
  bottomInset: number;
  /** The row above the composer (ComposerRow): Jump to bottom is its, and it is told the live turn's message; the list draws no chip. */
  bridge?: TimelineBridge | undefined;
}) {
  const { since, reviews, ...conversation } = useEmberConversation(threadId, working);
  const { rows, turnOf } = useSinceLine(threadId, conversation, bottomInset, bridge);
  const bubbles = useBubbles(threadId, rows);
  const overlay = useCallback(
    (o: TimelineOverlay<ConversationRow>) => <PromptRail threadId={threadId} list={o.list} rows={railRows(o.rows)} bottomInset={o.bottomInset} />,
    [threadId],
  );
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
    <EmberReviews reviews={reviews}>
      <EmberReviewHost>
        <TextMarkdownContext.Provider value={emberMarkdown}>
          <Bubbles value={bubbles}>
          <TimelineList
            threadId={threadId}
            rows={rows}
            bottomInset={bottomInset}
            renderRow={renderRow}
            estimateRow={estimate}
            turns
            turnOf={turnOf}
            place={threadId}
            overlay={overlay}
            bridge={bridge}
          />
          </Bubbles>
        </TextMarkdownContext.Provider>
      </EmberReviewHost>
    </EmberReviews>
  );
}

function emberMarkdown(text: string) {
  return <EmberMarkdown text={text} />;
}

/** Keep the thread's TextRow (including the code and cite contexts) around Ember's prose. */
function LinkedReply({ row }: { row: Extract<ConversationRow, { type: "text" }> }) {
  const markdown = useCallback((text: string) => <EmberMarkdown text={text} links={row.links} />, [row.links]);
  return (
    <TextMarkdownContext.Provider value={markdown}>
      <TimelineRowView row={row} />
    </TextMarkdownContext.Provider>
  );
}

/** A link the reply's own line or card draws is hidden; another goes to that line or card. Unknown links still open the board. */
export function EmberMarkdown({ text, links }: { text: string; links?: ResultLinks | undefined }) {
  const { threadId } = useThreadCtx();
  const parts = useMemo(() => splitTaskLinks(text), [text]);
  return parts.map((p, i) => {
    if (p.kind === "md") return <ThreadMarkdown key={i}>{p.text}</ThreadMarkdown>;
    const link = links?.get(p.id);
    if (!link) return <TaskPointer key={i} id={p.id} name={p.title} />;
    if (link === "here") return null;
    return (
      <button
        key={i}
        type="button"
        className="my-1 flex max-w-full cursor-pointer items-center gap-1 rounded-md text-caption-sm hover:text-cf-text focus-visible:ring-2 focus-visible:ring-cf-focus/50"
        aria-label={link.key.startsWith("ember-result:") ? `Go to result for ${p.title}` : `Go to ${p.title}`}
        onClick={() => {
          getTimeline(threadId)?.showRow(link.key, "start");
        }}
      >
        {link.below ? <ArrowDown className="size-3.5 shrink-0" aria-hidden /> : <ArrowUp className="size-3.5 shrink-0" aria-hidden />}
        <Tip label={p.title} whenTruncated>
          <span className="truncate">{p.title}</span>
        </Tip>
      </button>
    );
  });
}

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
 * Where the app's restart cut Ember's turn (ember/lib/ember emberRows): "Code Foundry restarted at 01:26
 * while Ember was working", a muted line at the cut turn's end.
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
