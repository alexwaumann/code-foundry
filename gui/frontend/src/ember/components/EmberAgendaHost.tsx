import { useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CalendarClock, ChevronRight } from "lucide-react";
import { useElementWidth } from "@/lib/useElementWidth";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { nextFollowUps, useFollowUpNow, waitingFollowUps } from "@/ember/lib/emberFollowUps";
import { cn } from "@/lib/utils";
import { useEmberStore } from "@/ember/stores/ember";
import { EmberAgenda } from "./EmberAgenda";
import { EmberFocusContext } from "./useEmberFocus";
import { jumpToRequestItem } from "./requestJump";
import { AgendaContext, useAgenda } from "./useAgenda";

const day = new Intl.DateTimeFormat(undefined, { weekday: "short" });
const time = new Intl.DateTimeFormat(undefined, { hour: "numeric" });
const precise = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * The follow-ups beside the ⋯ menu, whenever there are any: the next one's time, "Review" for
 * proposed changes, "Check agenda" for a problem, and, amber, "Needs you" while some wait on the
 * user (a question, a missed run: the request strip showed those; the agenda lists them first).
 */
export function FollowUpClock({ threadId }: { threadId: string }) {
  const agenda = useAgenda();
  const board = useEmberStore((s) => s.board?.status.threadId === threadId ? s.board : null);
  const upcoming = nextFollowUps(board);
  const waiting = waitingFollowUps(board).length;
  const next = upcoming[0];
  const proposals = board?.followUpProposals?.length ?? 0;
  const problem = board?.followUpError;
  if (!agenda || (!next && !proposals && !problem && !waiting)) return null;
  const date = new Date(next?.atMs ?? 0);
  const when = day.format(date) + " " + (date.getMinutes() ? precise : time).format(date);
  const text = problem ? "Check agenda" : proposals ? "Review" : waiting ? "Needs you" : when;
  const count = proposals || waiting || upcoming.length;
  const label = problem || (proposals ? "Review schedule changes"
    : waiting ? `${String(waiting)} ${waiting === 1 ? "follow-up needs" : "follow-ups need"} you`
    : "Next follow-up · " + (next?.title ?? "") + " · " + date.toLocaleString());
  const amber = proposals > 0 || !!problem || waiting > 0;
  return (
    <Tip label={label}>
      <Button type="button" variant="ghost" size="xs" data-testid="ember-follow-up-clock" aria-expanded={agenda.visible}
        aria-label={label + " · " + String(upcoming.length) + " upcoming"} onClick={() => { agenda.show(); }}
        className={cn("cf-ember-clock min-w-0 gap-1 border border-cf-border px-1.5 text-caption text-cf-text-secondary tabular-nums",
          agenda.visible && "bg-cf-info-surface text-cf-info-text", amber && "bg-cf-warning-surface text-cf-warning-text")}>
        <CalendarClock aria-hidden className={cn("size-3.5", !amber && "text-cf-info-text")} />
        <span className="truncate">{text}</span>
        {!!count && <span className="border-l border-current/20 pl-1.5 text-caption-sm">{count}{!proposals && !waiting && <span className="cf-ember-count"> upcoming</span>}</span>}
      </Button>
    </Tip>
  );
}

/** In the Requests dialog. `open` closes it and shows the agenda once it has given the keyboard back. */
export function FollowUpsLink({ open }: { open: () => void }) {
  const agenda = useAgenda();
  const count = useEmberStore((s) => s.board?.followUps?.filter((f) => f.state === "scheduled").length ?? 0);
  if (!agenda) return null;
  return (
    <Button type="button" variant="ghost" className="mx-4 mt-4 justify-start gap-2 bg-cf-info-surface text-cf-info-text" onClick={open}>
      <CalendarClock aria-hidden />Follow-ups
      <span className="ml-auto text-caption">{count > 0 && String(count) + " upcoming"}</span><ChevronRight aria-hidden />
    </Button>
  );
}

/** One mounted agenda remains in place while pinned or floating. Resizing the
 * pane cannot discard a proposed edit, a decision draft or the chat composer. */
export function EmberAgendaHost({ threadId, header, children }: { threadId: string; header: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [pin, setPin] = useState(false);
  const [selection, select] = useState("");
  const focus = useContext(EmberFocusContext);
  const board = useEmberStore((s) => open && s.board?.status.threadId === threadId ? s.board : null);
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const width = useElementWidth(open ? box : null);
  const panel = useRef<HTMLElement>(null);
  const origin = useRef<HTMLElement | null>(null);
  const canPin = (width ?? 0) >= (focus?.taskId ? 1140 : 670);
  const pinned = canPin && pin;
  const now = useFollowUpNow();
  const show = useCallback((id = "") => {
    if (!open) origin.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    // Already over the chat: nothing mounts to take the keyboard, and Escape is read in the panel.
    else if (!pinned) panel.current?.focus({ preventScroll: true });
    select(id);
    setOpen(true);
  }, [open, pinned]);
  const context = useMemo(() => ({ show, visible: open, selection: open ? selection : "" }), [show, open, selection]);
  function close(restore = true) {
    setOpen(false);
    if (restore) requestAnimationFrame(() => { origin.current?.focus({ preventScroll: true }); });
  }
  useLayoutEffect(() => {
    if (open && !pinned) panel.current?.focus({ preventScroll: true });
  }, [open, pinned]);
  return (
    <AgendaContext.Provider value={context}>
      {header}
      <div className="relative flex min-h-0 min-w-0 flex-1" ref={setBox}>
        <div className="@container/ember flex min-h-0 min-w-0 flex-1 flex-col" inert={!!board && !pinned}>
          {children}
        </div>
        {board && <>
          {!pinned && <button type="button" aria-label="Dismiss follow-ups" tabIndex={-1}
            className="absolute inset-0 z-20 bg-cf-scrim" onClick={() => { close(); }} />}
          {/* Its Escape is its own (data-keys-local): the window's keys do not hold it for a command the
              next list of commands might bind while that list is on its way (keys/bindings.ts chordFires). */}
          <aside ref={panel} data-testid="ember-agenda" tabIndex={-1} aria-label="Follow-ups" data-keys-local=""
            onKeyDown={(e) => {
              if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return;
              e.stopPropagation();
              e.preventDefault();
              if (selection) select("");
              else close();
            }}
            className={cn("flex min-h-0 min-w-0 flex-col overflow-hidden outline-none",
              pinned ? "w-[min(43%,25rem)] min-w-[20rem] shrink-0 border-l border-cf-border bg-cf-surface" :
                "absolute inset-y-2 right-2 z-30 w-[min(27rem,100%-1rem)] rounded-pane border border-cf-border-strong bg-cf-surface-overlay shadow-xl")}>
            <EmberAgenda board={board} now={now} selection={selection} onSelect={select}
              pinned={pinned} canPin={canPin} onPin={() => { setPin(!pinned); }} onClose={() => { close(); }}
              onJump={async (id) => {
                const shown = await jumpToRequestItem(threadId, id);
                if (shown && !pinned) close(false);
                return shown;
              }}
              onContinue={(f) => {
                if (focus?.continueFollowUp(f) && !pinned) close(false);
              }} />
          </aside>
        </>}
      </div>
    </AgendaContext.Provider>
  );
}
