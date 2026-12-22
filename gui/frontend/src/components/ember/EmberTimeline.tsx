import { createContext, memo, use, useCallback, useLayoutEffect, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { ArrowDown, ArrowUp, CircleAlert, Focus, GitBranch, Layers2, RotateCcw, SquareKanban } from "lucide-react";
import { ThreadMarkdown } from "@/components/thread/Code";
import { TextMarkdownContext, useThreadCtx } from "@/components/thread/context";
import { TimelineRowView } from "@/components/thread/rows";
import { PromptRail } from "@/components/thread/PromptRail";
import { TimelineList, type TimelineOverlay } from "@/components/thread/Timeline";
import type { TimelineBridge } from "@/components/thread/timelineBridge";
import { Tip } from "@/components/ui/tooltip";
import { useNow } from "@/lib/clock";
import { buildEmberRows, clockTime, restartCuts, splitTaskLinks, type RestartRow } from "@/lib/ember";
import { bubbleLayout, speakerOf, type BubbleLayout } from "@/lib/emberBubbles";
import { buildEmberConversation, conversationItem, finishedTimes, type ConversationRow, type EmberConversation, type ResultLinks } from "@/lib/emberConversation";
import { withFollowUps } from "@/lib/emberFollowUpJournal";
import { sentTime } from "@/lib/format";
import { decodeTimelineKey, type TimelineRow } from "@/lib/threadTimeline";
import { cn } from "@/lib/utils";
import { getTimeline } from "@/stores/cite";
import { useEmberStore, useLinkBranch, useLinkMeta, useLinkTitle, useLinkWaiting } from "@/stores/ember";
import { openEmberBoard } from "@/stores/emberPanel";
import { useThreadItem, useThreadStore, useTimelineKeys } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import { EmberJournalReceipt } from "./EmberJournalReceipt";
import { EmberLive } from "./EmberLive";
import { EmberResult } from "./EmberResult";
import { EmberReviewHost } from "./EmberReview";
import { ReplyToMessage } from "./EmberReply";
import { EmberReviews } from "./EmberReviewActions";
import { jumpToRequestItem } from "./requestJump";
import "./ember-journal.css";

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

/** Each message's place in its group of bubbles (lib/emberBubbles), by row key. */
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
  const { rows, turnOf, since, reviews } = useEmberConversation(threadId, working);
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
 * Where the app's restart cut Ember's turn (lib/ember emberRows): "Code Foundry restarted at 01:26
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
