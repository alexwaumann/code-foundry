import { useState } from "react";
import { ChevronLeft, ChevronRight, Clock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle } from "@/components/ui/dialog";
import { useNow } from "@/lib/clock";
import { useDialogShown, type DialogRenderProps } from "@/lib/openDialog";
import { addDays, compareDays, dayOf, formatClock, formatDay, monthGrid, monthTitle, parseTimeValue, sameDay, shiftMonth, SNOOZE_HOUR, wallTime, type Day } from "@/lib/snooze";
import { cn } from "@/lib/utils";
import { commandRun, runAsked, useClosesWhenGone, type AskedAnswer, type AskedRun } from "@/stores/askedOpenDialog";
import { snoozeThread, THREAD_COMMANDS, threadContext } from "@/stores/threadActions";
import { snoozeThreads } from "@/stores/bulkThreadActions";
import { useThreadsStore } from "@/stores/threads";

/** A week's columns, Sunday first: the letter shown, and the day's name for a screen reader. */
const WEEKDAYS = [
  ["S", "Sunday"],
  ["M", "Monday"],
  ["T", "Tuesday"],
  ["W", "Wednesday"],
  ["T", "Thursday"],
  ["F", "Friday"],
  ["S", "Saturday"],
] as const;
const DEFAULT_TIME = `${String(SNOOZE_HOUR).padStart(2, "0")}:00`;

/** The time input's value (HH:MM) of an instant, on the wall clock. */
function clockOf(ms: number): string {
  const d = new Date(ms);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * The month calendar: prev / next month (not before this month), Sunday-first weeks with
 * the neighbouring months' days muted, today outlined, the selected day filled, past days
 * disabled. Picking a day of another month shows that month.
 */
function Calendar({ now, selected, onSelect }: { now: number; selected: Day; onSelect: (d: Day) => void }) {
  const today = dayOf(now);
  const [view, setView] = useState({ year: selected.year, month: selected.month });
  const atFirst = view.year === today.year && view.month === today.month;
  const nav = (by: 1 | -1) => {
    setView((v) => shiftMonth(v.year, v.month, by));
  };
  return (
    <div className="flex flex-col gap-2" data-testid="snooze-calendar">
      <div className="flex items-center">
        <span className="text-label" data-testid="snooze-month">
          {monthTitle(view.year, view.month)}
        </span>
        <span className="ml-auto flex items-center gap-0.5">
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Previous month"
            disabled={atFirst}
            onClick={() => {
              nav(-1);
            }}
            data-testid="snooze-prev-month"
          >
            <ChevronLeft />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            aria-label="Next month"
            onClick={() => {
              nav(1);
            }}
            data-testid="snooze-next-month"
          >
            <ChevronRight />
          </Button>
        </span>
      </div>
      <div className="grid grid-cols-7 gap-0.5 text-center" role="grid" aria-label={monthTitle(view.year, view.month)}>
        {WEEKDAYS.map(([letter, name]) => (
          <span key={name} className="py-1 text-caption-sm" role="columnheader" aria-label={name}>
            {letter}
          </span>
        ))}
        {monthGrid(view.year, view.month)
          .flat()
          .map((d) => {
            const past = compareDays(d, today) < 0;
            const outside = d.month !== view.month;
            const isSelected = sameDay(d, selected);
            const isToday = sameDay(d, today);
            return (
              <button
                key={`${String(d.year)}-${String(d.month)}-${String(d.day)}`}
                type="button"
                role="gridcell"
                disabled={past}
                aria-selected={isSelected}
                aria-label={formatDay(d, now)}
                data-day={`${String(d.year)}-${String(d.month + 1).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`}
                data-today={isToday || undefined}
                className={cn(
                  "h-8 rounded-md border border-transparent text-body-sm tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-cf-focus/50 disabled:pointer-events-none disabled:opacity-35",
                  isSelected ? "bg-cf-accent font-medium text-cf-accent-foreground" : "hover:bg-cf-control-hover",
                  isToday && !isSelected && "border-cf-border",
                  outside && !isSelected && "text-cf-text-muted",
                )}
                onClick={() => {
                  onSelect(d);
                  if (outside) setView({ year: d.year, month: d.month });
                }}
              >
                {d.day}
              </button>
            );
          })}
      </div>
    </div>
  );
}

/** What the dialog is opened with (./openSnoozeDialog.ts). */
export interface SnoozeUntilProps {
  threadId: string;
  /** The sidebar's selection when it snoozes several threads at once (the first is `threadId`); [] for one. */
  ids: readonly string[];
  /** The time the call that opened it gave (thread.snooze --at with ask), which it starts on; else tomorrow at 9:00 AM. */
  untilMs: number | null;
  /** The caller's ask that waits for it (stores/askedOpenDialog.ts); null for none. */
  asked: AskedAnswer | null;
}

/**
 * Snooze for a caller's ask: one thread.snooze of its threads, whose result answers the caller
 * (AskedAnswer.args). Some of several threads that could not be snoozed still end it: the daemon
 * answered the caller with what it did, and the toast names what failed, as the sidebar's bulk
 * snooze says it. Refused: the daemon's words.
 */
async function snoozeForAsk({ threadId, ids }: SnoozeUntilProps, args: Readonly<Record<string, string>>, at: string): Promise<AskedRun<null>> {
  const thread = (ids.length > 0 ? ids : [threadId]).join(",");
  const end = await commandRun(THREAD_COMMANDS.snooze, { at, thread, ...args }, { ctx: threadContext(threadId), inView: true });
  return end.ok || end.refusal === null ? { ok: true, value: null } : end;
}

/**
 * "Pick a date and time…" from the snooze menus, the palette's Snooze and a caller's thread.snooze
 * with ask (./openSnoozeDialog.ts): "Snooze until" over the thread's name (or "N threads"), the
 * calendar (tomorrow selected), a time (9:00 AM), and beside the buttons the day and time it comes
 * back. Snooze is off while that time is not in the future (a line in the error colour says why); it
 * invokes thread.snooze with the absolute time (never a confirmation), and adds no user action of
 * its own. Save for later is not here: it is its own entry in the Snooze menus.
 *
 * With `ids` (several threads from the sidebar's selection) they are snoozed by one thread.snooze
 * given all of them. With a caller's ask it stays open, pending, until its thread.snooze answers: a
 * refusal stays in it, and the caller waits on what the user does next; closing it without a snooze
 * is the user's no, and closing it while one runs leaves the run to answer (runAsked).
 */
export function SnoozeUntilDialog({ props, resolve, cancel }: DialogRenderProps<SnoozeUntilProps, void>) {
  const { threadId, ids, untilMs: given, asked } = props;
  const now = useNow(30_000);
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  const [day, setDay] = useState<Day>(() => (given === null ? addDays(dayOf(Date.now()), 1) : dayOf(given)));
  const [time, setTime] = useState(() => (given === null ? DEFAULT_TIME : clockOf(given)));
  const many = ids.length > 1;
  const parsed = parseTimeValue(time);
  const untilMs = parsed ? wallTime(day, parsed.hour, parsed.minute) : null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shown = useDialogShown();
  const gone = many ? "the threads were removed while their dialog was open" : "the thread was removed while its dialog was open";
  useClosesWhenGone(useThreadsStore((s) => (many ? ids : [threadId]).some((id) => id in s.byId)), busy, asked, gone, cancel);
  const ready = untilMs !== null && untilMs > now && !busy;
  // An edit of what the run sends makes its refusal stale: the line goes, and a close no longer answers with it.
  const edited = () => {
    setError(null);
    asked?.showing(null);
  };
  const submit = async () => {
    if (!ready) return;
    if (!asked) {
      resolve();
      void (many ? snoozeThreads(ids, untilMs) : snoozeThread(threadId, untilMs));
      return;
    }
    setBusy(true);
    setError(null);
    const at = new Date(untilMs).toISOString();
    // Its end answers the caller, also once the dialog has closed; a refusal that nothing shows then is toasted.
    const end = await runAsked(asked, (args) => snoozeForAsk(props, args, at), { shows: shown, failed: "Could not snooze" });
    if (!shown()) return;
    if (end.ok) {
      resolve();
      return;
    }
    setError(end.refusal);
    setBusy(false);
  };
  return (
    <DialogContent data-testid="snooze-dialog" data-thread={threadId}>
      <DialogHeader>
        <DialogTitle>Snooze until</DialogTitle>
        <DialogSubtitle>
          <span className="truncate" data-testid="snooze-dialog-thread">
            {many ? `${String(ids.length)} threads` : name || threadId}
          </span>
        </DialogSubtitle>
        <DialogDescription className="sr-only">Pick the day and time the {many ? "threads come" : "thread comes"} back to the list.</DialogDescription>
      </DialogHeader>
      <DialogBody>
        <Calendar
          now={now}
          selected={day}
          onSelect={(d) => {
            setDay(d);
            edited();
          }}
        />
        <label className="flex flex-col gap-1.5">
          <span className="text-label">Time</span>
          <span className="relative flex items-center">
            <Clock className="pointer-events-none absolute left-2.5 size-3.5 text-cf-text-muted" aria-hidden />
            <Input
              type="time"
              value={time}
              onChange={(e) => {
                setTime(e.target.value);
                edited();
              }}
              className="pl-8 tabular-nums"
              data-testid="snooze-time"
            />
          </span>
        </label>
      </DialogBody>
      {untilMs !== null && untilMs <= now ? (
        <DialogNotice tone="error" data-testid="snooze-past">
          That time has passed: pick a later one.
        </DialogNotice>
      ) : (
        error && (
          <DialogNotice tone="error" data-testid="snooze-error">
            {error}
          </DialogNotice>
        )
      )}
      {/* The day and time it comes back. */}
      <DialogButtons note={untilMs === null ? formatDay(day, now) : `${formatDay(day, now)} at ${formatClock(untilMs)}`}>
        <DialogButton onClick={cancel}>Cancel</DialogButton>
        <DialogButton main disabled={!ready && !busy} pending={busy} pendingLabel="Snoozing…" onClick={() => void submit()} data-testid="snooze-submit">
          Snooze
        </DialogButton>
      </DialogButtons>
    </DialogContent>
  );
}
