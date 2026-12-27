import { useState } from "react";
import { Check, Clock3, Play, Send } from "lucide-react";
import { actOnFollowUp, type EmberFollowUpView } from "@/ember/api/emberFollowUps";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { addDays, dayOf, MONTHS, wallTime } from "@/lib/snooze";
import { cn } from "@/lib/utils";
import { clockTime, localMinute, moveProblem, parseLocalMinute, stamp, timeZone } from "./emberAgendaModel";
import { useFollowUpAction } from "./useFollowUpAction";

type ActionProps = { followUp: EmberFollowUpView; now: number };

const notice = "space-y-2.5 rounded-lg border border-cf-warning/25 bg-linear-to-br from-cf-warning-surface to-transparent p-3";
const buttons = "flex flex-wrap items-center gap-1.5";
const quiet = "h-7 text-cf-text-muted";
const weekday = new Intl.DateTimeFormat("en-US", { weekday: "long" });

function Schedule({ at, now }: { at: number; now: number }) {
  const day = dayOf(at);
  return (
    <div className="flex items-center gap-3">
      <div aria-hidden className="w-11 shrink-0 overflow-hidden rounded-md border border-cf-border bg-cf-surface-raised text-center">
        <span className="block bg-cf-info-surface text-overline font-semibold text-cf-info-text">{MONTHS[day.month]}</span>
        <span className="block py-1 text-heading">{day.day}</span>
      </div>
      <time dateTime={new Date(at).toISOString()} className="min-w-0 text-label">
        <span className="sr-only">{MONTHS[day.month]} {day.day} </span>
        {weekday.format(at)} at {clockTime(at)}
        <span className="mt-0.5 block text-caption-sm">
          {day.year !== dayOf(now).year && <>{day.year} · </>}{timeZone(at, true)} · Once
        </span>
      </time>
    </div>
  );
}

function MoveForm({ followUp, now, busy, onSave, onBack }: ActionProps & {
  busy: boolean; onSave: (atMs: number) => void; onBack: () => void;
}) {
  const [base] = useState(() => Math.max(now, followUp.atMs));
  const [value, setValue] = useState(() => localMinute(base + 3_600_000));
  const [expired, setExpired] = useState<number>();
  const [review, setReview] = useState(false);
  const time = parseLocalMinute(value);
  const problem = moveProblem(time, followUp.atMs, Math.max(now, expired ?? now));
  const start = new Date(base);
  const options = [base + 3_600_000, wallTime(addDays(dayOf(base), 1), start.getHours(), start.getMinutes())];
  function submit() {
    if (problem || time === null) return;
    if (moveProblem(time, followUp.atMs)) {
      setExpired(time);
      return;
    }
    if (review) onSave(time);
    else setReview(true);
  }
  return (
    <div className="space-y-2.5 rounded-lg border border-cf-border bg-cf-surface-raised/40 p-3">
      <h4 className="text-subheading">{review ? "Confirm new time" : "Move this follow-up"}</h4>
      <p className="text-caption-sm tabular-nums">From {stamp(followUp.atMs, now, true)}</p>
      {!review && <>
        <div className="flex flex-col gap-1.5">
          {options.map((ms) => {
            const slot = localMinute(ms);
            const selected = value === slot;
            return (
              <Button key={ms} type="button" size="xs" variant="outline" aria-pressed={selected}
                className="h-auto min-h-8 justify-between gap-1 px-2 py-1.5 text-left text-caption-sm font-medium whitespace-normal text-cf-text aria-pressed:border-cf-info/50 aria-pressed:bg-cf-info-surface aria-pressed:text-cf-info-text"
                onClick={() => { setValue(slot); }}>
                {stamp(ms, now)}{selected && <Check aria-hidden />}
              </Button>
            );
          })}
        </div>
        <label className="block space-y-1 text-caption-sm">
          <span>New date and time</span>
          <Input autoFocus type="datetime-local" min={localMinute(now)} value={value} className="max-w-full px-2 text-body-sm"
            aria-invalid={!!problem} onChange={(e) => { setValue(e.target.value); }} />
        </label>
      </>}
      {problem ? <p role="alert" className="text-caption-sm text-cf-warning-text">{problem}</p> :
        time !== null && <p className="text-caption-sm font-medium text-cf-info-text tabular-nums">To {stamp(time, now, true)}</p>}
      <div className={buttons}>
        <Button type="button" size="xs" className="h-7" disabled={!!problem || busy} onClick={submit}>{review ? "Save new time" : "Review change"}</Button>
        <Button type="button" variant="ghost" size="xs" className={quiet} disabled={busy}
          onClick={() => { if (review) setReview(false); else onBack(); }}>{review ? "Edit time" : "Back"}</Button>
      </div>
    </div>
  );
}

/** A new revision must never inherit a confirmation or a draft answer to a
 * different question. The detail keys this editor by the board receipt. */
export function EmberFollowUpActions({ followUp: f, now }: ActionProps) {
  const [edit, setEdit] = useState<"move" | "cancel" | null>(null);
  const [answer, setAnswer] = useState("");
  const { busy, error, run, clearError } = useFollowUpAction();
  function change(next: typeof edit) {
    clearError();
    setEdit(next);
  }
  function reply(text: string) {
    if (text.trim()) void run(() => actOnFollowUp(f, "answer", { text: text.trim() }));
  }
  const canMove = f.state === "scheduled" || f.state === "missed";
  if (!canMove && f.state !== "needs") return null;
  return (
    <div className="space-y-3" aria-busy={busy} onKeyDown={(event) => {
      if (edit && event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.stopPropagation();
        event.preventDefault();
        if (!busy) change(null);
      }
    }}>
      {edit === "move" ? (
        <MoveForm followUp={f} now={now} busy={busy} onBack={() => { change(null); }}
          onSave={(atMs) => { void run(() => actOnFollowUp(f, "move", { atMs })); }} />
      ) : edit === "cancel" ? (
        <div className={notice}>
          <h4 className="text-subheading">Cancel this follow-up?</h4>
          <p className="text-body-sm text-cf-text/85">Ember will stop this follow-up. The original request stays in chat.</p>
          <div className={buttons}>
            <Button type="button" size="xs" variant="destructive" className="h-7" disabled={busy}
              onClick={() => { void run(() => actOnFollowUp(f, "cancel")); }}>Cancel follow-up</Button>
            <Button autoFocus type="button" size="xs" variant="ghost" className={quiet} disabled={busy}
              onClick={() => { change(null); }}>Keep it</Button>
          </div>
        </div>
      ) : <>
        {f.state === "scheduled" && <Schedule at={f.atMs} now={now} />}
        {f.state === "missed" && <div className={notice}>
          <h4 className="text-subheading">Missed {stamp(f.atMs, now)}</h4>
          {f.outcome && <p className="selectable whitespace-pre-wrap">{f.outcome}</p>}
          <Button type="button" size="xs" className="h-7" disabled={busy}
            onClick={() => { void run(() => actOnFollowUp(f, "run")); }}><Play aria-hidden />Run now</Button>
        </div>}
        {f.state === "needs" && <div className={notice}>
          <h4 className="selectable text-subheading whitespace-pre-wrap">{f.question}</h4>
          {f.choices.length > 0 && <div className={buttons}>
            {f.choices.map((choice, i) => (
              <Button key={i} type="button" size="xs" variant={i ? "outline" : "default"} disabled={busy || !choice.trim()}
                className="h-auto min-h-7 max-w-full py-1.5 text-left wrap-anywhere whitespace-pre-wrap"
                onClick={() => { reply(choice); }}>{choice}</Button>
            ))}
          </div>}
          <Textarea rows={2} aria-label="Your answer" placeholder={f.choices.length ? "Or write your own answer…" : "Write your answer…"}
            className="min-h-14 resize-y bg-cf-surface text-body-sm" value={answer} disabled={busy} onChange={(e) => { setAnswer(e.target.value); }} />
          <Button type="button" size="xs" className="h-7" disabled={busy || !answer.trim()}
            onClick={() => { reply(answer); }}><Send aria-hidden />Send answer</Button>
        </div>}
        <div className={buttons}>
          {canMove && <Button type="button" size="xs" variant="outline" className="h-7" disabled={busy}
            onClick={() => { change("move"); }}><Clock3 aria-hidden />Change time</Button>}
          <Button type="button" size="xs" variant="ghost" className={cn(quiet, "hover:text-cf-error-text")} disabled={busy}
            onClick={() => { change("cancel"); }}>Cancel follow-up</Button>
        </div>
      </>}
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
    </div>
  );
}
