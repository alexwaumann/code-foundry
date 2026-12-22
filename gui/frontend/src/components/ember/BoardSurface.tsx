import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { AlarmClock, Circle, CircleCheck, CirclePause, CircleX, GitBranch, ListChecks, MessageCircleQuestion, Reply, X } from "lucide-react";
import type { EmberTaskView } from "@/api/ember";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { StatusCircle } from "@/components/status/StatusCircle";
import { useNow } from "@/lib/clock";
import { formatAge } from "@/lib/duration";
import { boardCards, boardGroups, boardRows, cardAsk, cardMeta, cardWorks, timerRows, unclosed, unclosedWords, type BoardCard, type BoardRow, type CardAsk, type TaskDot, type TimerRow } from "@/lib/ember";
import { statusToneText, type StatusTone } from "@/lib/statusLine";
import { cn } from "@/lib/utils";
import { runCommandForResult } from "@/stores/commands";
import { holdEmberBoard, useBoardCounts, useEmberStore, useEmberTasks, useEmberTimers } from "@/stores/ember";
import { useOpenRequests } from "@/stores/thread";
import { answerAsk } from "./boardAnswer";
import { replyFromBoard } from "./boardReply";
import { Flame } from "./Flame";
import { Coals } from "./place/Coals";
import { useEmberInChat } from "./place/ember";
import { openThread } from "@/stores/openThread";

/** Done today shows this many cards until "+N more" is clicked. */
const DONE_CAP = 10;

const DOT: Readonly<Record<TaskDot, string>> = {
  doing: "bg-cf-info",
  blocked: "bg-cf-warning",
  done: "bg-cf-success",
  open: "border-[1.5px] border-cf-text-muted opacity-70",
};

/** The sidebar's status colours, muted for "muted". */
const toneText = (tone: StatusTone): string => (tone === "muted" ? "text-cf-text-muted" : statusToneText[tone]);

function Dot({ dot }: { dot: TaskDot }) {
  return <span className={cn("block size-1.75 shrink-0 rounded-full", DOT[dot])} data-dot={dot} aria-hidden />;
}

/**
 * The tree's geometry, in px from the card's text edge (its icon is 14px, centred on 7): a row
 * at depth d starts its dot at ROW_INSET + d * ROW_STEP; the line at level 0 runs under the
 * card's icon, the line at level l > 0 under the dots of the rows at depth l - 1.
 */
const ROW_INSET = 24;
const ROW_STEP = 18;
const ROW_HEIGHT = 26;
// Whole pixels, so a 1x screen draws the line sharp.
const railX = (level: number): number => (level === 0 ? 6 : ROW_INSET + 3 + ROW_STEP * (level - 1));
const rowInset = (depth: number): number => ROW_INSET + ROW_STEP * depth;

/**
 * One vertical piece of the tree line at `level`, from `top` px to the bottom of its row. The
 * line's colour is opaque (border-strong), so where two pieces meet or overlap (an elbow and the
 * line going on, a row and the branch line under it) it stays one even line.
 */
function Rail({ level, top = 0 }: { level: number; top?: number }) {
  return <span className="absolute bottom-0 w-px bg-cf-border-strong" style={{ left: railX(level), top }} data-rail={level} aria-hidden />;
}

/**
 * The tree line through a row: the lines going on past it at the levels above, its elbow from
 * the line at its level to its dot, the line going on below the elbow to a later sibling, and
 * one from its dot down to its team.
 */
function RowLines({ row }: { row: BoardRow }) {
  const elbow: CSSProperties = { left: railX(row.depth), width: rowInset(row.depth) - 6 - railX(row.depth), height: ROW_HEIGHT / 2 };
  return (
    <>
      {row.rails.map((on, level) => (on && level < row.depth ? <Rail key={level} level={level} /> : null))}
      <span className="absolute top-0 rounded-bl-sm border-b border-l border-cf-border-strong" style={elbow} data-elbow={row.depth} aria-hidden />
      {/* The whole height: the elbow's rounded corner leaves the line, so a piece starting under it would leave a gap. */}
      {row.rails[row.depth] && <Rail level={row.depth} />}
      {row.children && <Rail level={row.depth + 1} top={ROW_HEIGHT / 2 + 4} />}
    </>
  );
}

/** A done subtask's branch, under its row. */
function BranchLine({ branch, className, testId }: { branch: string; className?: string; testId: string }) {
  return (
    <Tip label={branch} whenTruncated>
      <p className={cn("flex min-w-0 items-center gap-1 text-caption text-cf-text-muted", className)} data-testid={testId}>
        <GitBranch className="size-3 shrink-0" aria-hidden />
        <span className="truncate font-mono">{branch}</span>
      </p>
    </Tip>
  );
}

/**
 * A thread under its card, on the tree line: its dot, the subtask's title or the worker's name
 * (cut last), its report or status (a done subtask's outcome), and how long ago it last did
 * something; a done subtask's branch under it; a lead's team hangs one level deeper.
 */
function ThreadRow({ row, now }: { row: BoardRow; now: number }) {
  const body = (
    <>
      <RowLines row={row} />
      <Dot dot={row.dot} />
      <Tip label={row.title} whenTruncated>
        <span className={cn("min-w-0 shrink truncate", row.threadId === "" && row.depth > 0 ? "text-cf-text-muted" : "text-cf-text/90")} data-testid="ember-worker-title">
          {row.title}
        </span>
      </Tip>
      {row.meta.text && (
        <Tip label={row.meta.text} whenTruncated>
          <span
            className={cn(
              "truncate text-right",
              // A report gives the name the room first; a status word ("Needs input") stays whole up to a point.
              row.report ? "min-w-10 flex-1 basis-0" : "ml-auto max-w-28 shrink-0",
              toneText(row.meta.tone),
            )}
            data-testid="ember-worker-meta"
          >
            {row.meta.text}
          </span>
        </Tip>
      )}
      {row.atMs !== null && (
        <span className={cn("w-7 shrink-0 text-right text-caption-sm text-cf-text-muted tabular-nums", !row.meta.text && "ml-auto")} data-testid="ember-worker-age">
          {formatAge(row.atMs, now, { minutes: true, hours: true, days: true, ago: false })}
        </span>
      )}
    </>
  );
  const cls = "relative flex w-full min-w-0 items-center gap-2 rounded-md pr-1 text-left text-caption";
  const style: CSSProperties = { height: ROW_HEIGHT, paddingLeft: rowInset(row.depth) };
  const team = row.depth > 0 || undefined;
  const line =
    row.threadId === "" ? (
      <div className={cn(cls, "cursor-default")} style={style} data-testid="ember-worker" data-subtask={row.subtask || undefined} data-team={team} data-depth={row.depth}>
        {body}
      </div>
    ) : (
      <button
        type="button"
        className={cn(cls, "cursor-pointer outline-none hover:bg-cf-control-hover/50 focus-visible:bg-cf-control-hover/50")}
        style={style}
        data-testid="ember-worker"
        data-thread={row.threadId}
        data-subtask={row.subtask || undefined}
        data-team={team}
        data-depth={row.depth}
        onClick={() => {
          openThread(row.threadId);
        }}
      >
        {body}
      </button>
    );
  if (!row.branch && !row.outcome) return line;
  // Under the name, past the dot: the branch, then what the piece came to (a cancelled one's why).
  return (
    <>
      {line}
      <div className="relative -mt-1 flex min-w-0 items-center gap-1 pr-1 pb-1 text-caption text-cf-text-muted" style={{ paddingLeft: rowInset(row.depth) + 15 }}>
        {row.rails.map((on, level) => (on ? <Rail key={level} level={level} /> : null))}
        {row.branch && <BranchLine branch={row.branch} className="max-w-[60%] shrink-0" testId="ember-worker-branch" />}
        {row.branch && row.outcome && <span aria-hidden>·</span>}
        {row.outcome && (
          <Tip label={row.outcome} whenTruncated>
            <span className="min-w-0 truncate" data-testid="ember-worker-outcome">
              {row.outcome}
            </span>
          </Tip>
        )}
      </div>
    </>
  );
}

/**
 * A blocked task's outcome in amber, three lines at most (a worker's error can run to
 * dozens); a click opens it in full and closes it again.
 */
function BlockedOutcome({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  return (
    <button
      type="button"
      className={cn(
        "w-full cursor-pointer rounded-sm text-left text-caption break-words whitespace-pre-line text-cf-warning-text outline-none focus-visible:ring-2 focus-visible:ring-cf-focus/50",
        !open && "line-clamp-3",
      )}
      aria-expanded={open}
      data-testid="ember-task-outcome"
      onClick={() => {
        setOpen(!open);
      }}
    >
      {text}
    </button>
  );
}

/** What a card waits on the user for, two lines at most, and Answer (EmberDecision's words: the request's line, else the question). */
function AskLine({ ask, task }: { ask: CardAsk; task: string }) {
  const [request] = useOpenRequests(ask.worker);
  const text = request?.summary || ask.question || ask.status || "A thread is waiting for your answer";
  return (
    <div className="mt-1 mb-1 flex min-w-0 items-end gap-2 pl-5.5" data-testid="ember-task-ask">
      <Tip label={text} whenTruncated maxLines={12}>
        <p className="line-clamp-2 min-w-0 flex-1 text-caption wrap-anywhere text-cf-text-secondary" data-testid="ember-task-ask-text">
          {text}
        </p>
      </Tip>
      <Button
        variant="outline"
        size="xs"
        className="shrink-0"
        aria-label={`Answer: ${task}`}
        data-testid="ember-task-answer"
        onClick={() => {
          answerAsk(ask, request?.requestId ?? null);
        }}
      >
        Answer
      </Button>
    </div>
  );
}

/** A card's status icon: a question while it needs the user, paused while blocked, the working circle while doing. */
function CardIcon({ card, asks }: { card: BoardCard; asks: boolean }) {
  const cls = "size-3.5 shrink-0";
  const state = card.task.state;
  if (asks) return <MessageCircleQuestion className={cn(cls, "text-cf-warning-text")} data-icon="asks" aria-hidden />;
  if (state === "blocked") return <CirclePause className={cn(cls, "text-cf-warning-text")} data-icon="blocked" aria-hidden />;
  if (state === "doing") {
    const works = cardWorks(card);
    return <StatusCircle tone={works ? "working" : "waiting"} className={cls} data-icon={works ? "working" : "waiting"} aria-hidden />;
  }
  if (state === "done") return <CircleCheck className={cn(cls, "text-cf-success-text")} data-icon="done" aria-hidden />;
  if (state === "cancelled") return <CircleX className={cn(cls, "text-cf-text-muted")} data-icon="cancelled" aria-hidden />;
  return <Circle className={cn(cls, "text-cf-text-muted")} data-icon="todo" aria-hidden />;
}

/**
 * A task's card: its status icon, title, "1 of 3 done" or its status; whether it waits on Ember
 * alone ("Worker reported done, waiting for Ember to check"), a blocked task's reason, a done
 * one's outcome and branch; what it waits on the user for, with Answer; its threads, always shown,
 * on a tree line from the card.
 */
function TaskCard({ card, now, focused }: { card: BoardCard; now: number; focused: string | null }) {
  const t = card.task;
  const meta = cardMeta(card);
  const ask = cardAsk(card);
  const check = unclosedWords(t, card.subtasks);
  const checkTone = unclosed(t, card.subtasks) === "report" && t.thread?.reportStatus !== "done" && t.thread?.reportStatus !== "finished" ? statusToneText.amber : statusToneText.emerald;
  const rows = boardRows(card);
  const closed = (t.state === "done" || t.state === "cancelled") && t.outcome;
  return (
    <li
      className={cn("group/card rounded-lg border border-cf-divider px-2.5 pt-2 pb-1.5 transition-shadow", ask && "border-cf-warning/35", focused === t.id && "ring-2 ring-cf-focus/60")}
      data-testid="ember-task"
      data-task={t.id}
      data-state={t.state}
      data-asks={ask ? true : undefined}
      data-focused={focused === t.id || undefined}
    >
      <div className="flex min-h-5 min-w-0 items-center gap-2">
        <CardIcon card={card} asks={ask !== null} />
        <Tip label={t.title} whenTruncated>
          <span className={cn("min-w-0 truncate text-label font-semibold", t.state === "cancelled" && "text-cf-text-muted line-through")} data-testid="ember-task-title">
            {t.title}
          </span>
        </Tip>
        <Tip label="Reply">
          <Button
            variant="ghost"
            size="icon-xs"
            className="-my-1 shrink-0 text-cf-text-muted opacity-0 group-hover/card:opacity-100 group-focus-within/card:opacity-100 hover:text-cf-text [@media(hover:none)]:opacity-100"
            aria-label={`Reply about ${t.title}`}
            data-testid="ember-task-reply"
            onClick={() => {
              replyFromBoard(t);
            }}
          >
            <Reply aria-hidden />
          </Button>
        </Tip>
        <span className="flex-1" />
        <span className={cn("shrink-0 text-caption tabular-nums", toneText(meta.tone))} data-testid="ember-task-meta">
          {meta.text}
        </span>
      </div>
      {(check || (t.state === "blocked" && t.outcome) || closed || t.branch) && (
        <div className="flex min-w-0 flex-col pl-5.5">
          {check && (
            <p className={cn("truncate text-caption", checkTone)} data-testid="ember-task-unclosed">
              {check}
            </p>
          )}
          {t.state === "blocked" && t.outcome && <BlockedOutcome text={t.outcome} />}
          {closed && (
            <Tip label={t.outcome} whenTruncated>
              <p className="truncate text-caption text-cf-text-muted" data-testid="ember-task-outcome">
                {t.outcome}
              </p>
            </Tip>
          )}
          {t.branch && <BranchLine branch={t.branch} testId="ember-task-branch" />}
        </div>
      )}
      {ask && <AskLine ask={ask} task={t.title} />}
      {rows.length > 0 ? (
        <div className="mt-0.5 flex min-w-0 flex-col" data-testid="ember-task-threads">
          {rows.map((r) => (
            <ThreadRow key={r.key} row={r} now={now} />
          ))}
        </div>
      ) : (
        <div className="h-0.5" />
      )}
    </li>
  );
}

/**
 * One of Ember's timers, laid out as a worker line: a clock where the dot sits, its note
 * (or "Reminder"), "every 2m" for a repeating one, when it fires, and an × that cancels it
 * (thread.unsubscribe; the row goes when the board says so).
 */
function TimerLine({ row }: { row: TimerRow }) {
  const [cancelling, setCancelling] = useState(false);
  return (
    <div className="flex h-6 w-full min-w-0 items-center gap-2 rounded-sm pl-1 text-caption" data-testid="ember-timer" data-timer={row.id}>
      <AlarmClock className="size-3 shrink-0 text-cf-text-muted" aria-hidden />
      <Tip label={row.title} whenTruncated>
        <span className={cn("min-w-0 flex-1 truncate", row.noted ? "text-cf-text/90" : "text-cf-text-muted")} data-testid="ember-timer-note">
          {row.title}
        </span>
      </Tip>
      {row.every && (
        <span className="shrink-0 text-cf-text-muted" data-testid="ember-timer-every">
          {row.every}
        </span>
      )}
      <span className="shrink-0 text-cf-text-muted tabular-nums" data-testid="ember-timer-when">
        {row.when}
      </span>
      <Button
        variant="ghost"
        size="icon-xs"
        className="-my-1 shrink-0 text-cf-text-muted hover:text-cf-text"
        aria-label={`Cancel the timer${row.noted ? `: ${row.title}` : ""}`}
        disabled={cancelling}
        data-testid="ember-timer-cancel"
        onClick={() => {
          setCancelling(true);
          void runCommandForResult("thread.unsubscribe", { subscription: row.id }, { quiet: true }).then(() => {
            setCancelling(false);
          });
        }}
      >
        <X aria-hidden />
      </Button>
    </div>
  );
}

/** The Scheduled section's one card: Ember's timers, soonest first. */
function TimersCard({ rows }: { rows: readonly TimerRow[] }) {
  return (
    <li className="flex min-w-0 flex-col rounded-lg border border-cf-divider py-1.5 pr-1.5 pl-2.5" data-testid="ember-timers">
      {rows.map((r) => (
        <TimerLine key={r.id} row={r} />
      ))}
    </li>
  );
}

function Section({ id, label, count, tone, children }: { id: string; label: string; count?: number; tone?: "amber"; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-1.5" data-testid={`ember-section-${id}`}>
      <h3 className={cn("flex gap-1.5 text-overline text-cf-text-muted", tone === "amber" && "text-cf-warning-text")}>
        {label}
        {count !== undefined && (
          <span className="tabular-nums opacity-75" data-testid="ember-section-count">
            {count}
          </span>
        )}
      </h3>
      <ul className="flex min-w-0 flex-col gap-2">{children}</ul>
    </section>
  );
}

/** Scrolls the board to the task a link asked for (stores/ember.ts focus) and marks it for a moment. */
function useFocusedTask(scroller: React.RefObject<HTMLDivElement | null>, tasks: readonly EmberTaskView[]) {
  const focus = useEmberStore((s) => s.focus);
  // The last focus request whose mark went (its seq).
  const [faded, setFaded] = useState(0);
  // A subtask's card is its parent's.
  const task = focus === null ? undefined : tasks.find((t) => t.id === focus.id);
  const card = task ? (task.parentId && tasks.some((t) => t.id === task.parentId) ? task.parentId : task.id) : null;
  useEffect(() => {
    if (!focus || card === null) return;
    scroller.current?.querySelector(`[data-task="${card}"]`)?.scrollIntoView({ block: "center" });
    const t = setTimeout(() => {
      setFaded(focus.seq);
    }, 1600);
    return () => {
      clearTimeout(t);
    };
  }, [focus, card, scroller]);
  return { target: card, marked: focus !== null && focus.seq !== faded ? card : null };
}

/**
 * The Board surface (docs/notes/ember-3-gui.md): Ember's task board, live from one
 * WatchBoard stream (held while the tab shows). Needs you (a worker waits on the user: its
 * question and Answer), In progress (blocked, then doing), Up next (todo), Scheduled (Ember's
 * timers, each with an × that cancels it) and Done today (done or cancelled since midnight, ten
 * until "+N more"), each with its count; a card per top-level task with its threads always
 * beneath it on a tree line. A thread row opens its thread. The tasks are Ember's to change;
 * nothing here edits them.
 */
export function BoardSurface() {
  useEffect(() => holdEmberBoard(), []);
  const resetId = useEmberStore((s) => s.reset?.resetId ?? s.board?.resetId);
  return <Board key={resetId} />;
}

function Board() {
  const loaded = useEmberStore((s) => s.board !== null);
  const error = useEmberStore((s) => s.error);
  const tasks = useEmberTasks();
  const now = useNow(30_000);
  const counts = useBoardCounts(now);
  const sections = boardGroups(tasks, now);
  const timers = timerRows(useEmberTimers(), now);
  const [allDone, setAllDone] = useState(false);
  // Ember is beside the board then, so the tray has only its coals.
  const inChat = useEmberInChat();
  const scroller = useRef<HTMLDivElement>(null);
  const { target, marked } = useFocusedTask(scroller, tasks);
  // A link from a previous visit can point past today's cap or even past midnight.
  // Keep its card available when the focus ring fades, without loading a second board.
  const done = allDone ? sections.doneToday : sections.doneToday.filter((c, index) => index < DONE_CAP || c.task.id === target);
  const earlier = target && ![...sections.needsYou, ...sections.inProgress, ...sections.upNext, ...done].some((c) => c.task.id === target)
    ? boardCards(tasks).find((c) => c.task.id === target) : undefined;
  const more = sections.doneToday.length - done.length;
  const empty = !earlier && sections.needsYou.length + sections.inProgress.length + sections.upNext.length + sections.doneToday.length + timers.length === 0;
  return (
    <div className="@container flex min-h-0 flex-1 flex-col" data-testid="ember-board">
      <header className="flex min-w-0 items-baseline gap-2 border-b border-cf-divider px-4 pt-2 pb-2.5" data-testid="ember-board-header">
        <h2 className="text-heading">Board</h2>
        <span className="min-w-0 truncate text-caption text-cf-text-muted tabular-nums" data-testid="ember-board-counts">
          {counts.inProgress} in progress · {counts.upNext} up next
          {counts.scheduled > 0 && ` · ${String(counts.scheduled)} scheduled`}
        </span>
      </header>
      <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto px-4 py-3">
        {!loaded ? (
          <p className="text-caption text-cf-text-muted">{error ? `Cannot load the board: ${error.replace(/\.+$/, "")}. Retrying…` : "Loading the board…"}</p>
        ) : empty ? (
          <div className="flex flex-col items-center gap-1 pt-9 text-center" data-testid="ember-board-empty">
            <div className="relative mb-3 w-37 pb-2.5 text-cf-text-muted" aria-hidden>
              <span className="absolute top-6 left-3 grid h-12 w-10 -rotate-22 place-items-center rounded-md border border-cf-border-strong bg-cf-surface-sunken">
                <ListChecks className="size-5" />
              </span>
              <span className="absolute top-6 right-3 grid h-12 w-10 rotate-22 place-items-center rounded-md border border-cf-border-strong bg-cf-surface-sunken">
                <GitBranch className="size-5" />
              </span>
              {inChat ? <Coals className="tray" /> : <Flame state="idle" size="hero" still peek />}
              <span className="absolute inset-x-2 -bottom-0.5 h-5 rounded-t-sm rounded-b-pane border border-cf-border-strong bg-cf-control">
                <span className="mx-auto mt-1 block h-1 w-9 rounded-full bg-cf-surface" />
              </span>
            </div>
            <p className="text-heading">Nothing on the board yet</p>
            <p className="text-caption text-cf-text-muted">Your first task will appear here.</p>
          </div>
        ) : (
          <div className="flex min-w-0 flex-col gap-4">
            {earlier && (
              <Section id="earlier" label="Earlier">
                <TaskCard card={earlier} now={now} focused={marked} />
              </Section>
            )}
            {sections.needsYou.length > 0 && (
              <Section id="needs-you" label="Needs you" count={sections.needsYou.length} tone="amber">
                {sections.needsYou.map((c) => (
                  <TaskCard key={c.task.id} card={c} now={now} focused={marked} />
                ))}
              </Section>
            )}
            {sections.inProgress.length > 0 && (
              <Section id="in-progress" label="In progress" count={sections.inProgress.length}>
                {sections.inProgress.map((c) => (
                  <TaskCard key={c.task.id} card={c} now={now} focused={marked} />
                ))}
              </Section>
            )}
            {sections.upNext.length > 0 && (
              <Section id="up-next" label="Up next" count={sections.upNext.length}>
                {sections.upNext.map((c) => (
                  <TaskCard key={c.task.id} card={c} now={now} focused={marked} />
                ))}
              </Section>
            )}
            {timers.length > 0 && (
              <Section id="scheduled" label="Scheduled" count={timers.length}>
                <TimersCard rows={timers} />
              </Section>
            )}
            {sections.doneToday.length > 0 && (
              <Section id="done-today" label="Done today" count={sections.doneToday.length}>
                {done.map((c) => (
                  <TaskCard key={c.task.id} card={c} now={now} focused={marked} />
                ))}
                {more > 0 && (
                  <li>
                    <button
                      type="button"
                      className="w-full rounded-md px-2 py-1 text-left text-caption text-cf-text-muted outline-none hover:bg-cf-control-hover/50 hover:text-cf-text focus-visible:bg-cf-control-hover/50"
                      data-testid="ember-done-more"
                      onClick={() => {
                        setAllDone(true);
                      }}
                    >
                      +{more} more
                    </button>
                  </li>
                )}
              </Section>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
