import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { Activity, CheckCircle2, ChevronRight, CircleAlert, Clock, X } from "lucide-react";
import { VirtualStack } from "@/lib/VirtualStack";
import { StatusCircle } from "@/components/status/StatusCircle";
import { useThreadActivity } from "@/components/thread/activity";
import { useThreadCtx } from "@/components/thread/context";
import { TimelineRowView } from "@/components/thread/rows";
import { Button } from "@/components/ui/button";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { Tip } from "@/components/ui/tooltip";
import { buildEmberActivity, workSummary, type ActivityEntry } from "@/ember/lib/ember";
import { sentTime } from "@/lib/format";
import { canonicalModelName } from "@/lib/models";
import { decodeTimelineKey, turnCostLabel } from "@/lib/threadTimeline";
import { tookText } from "@/lib/toolSummary";
import { parseUserMessage, promptCopyText } from "@/lib/userMessage";
import { cn } from "@/lib/utils";
import { useEmberStore } from "@/ember/stores/ember";
import { useModelChoices } from "@/stores/settings";
import { useThreadItem, useThreadStore, useTimelineKeys } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";

function Entry({ entry, live }: { entry: ActivityEntry; live: boolean }) {
  const { threadId } = useThreadCtx();
  const initial = useThreadItem(threadId, entry.key);
  const last = useThreadItem(threadId, entry.end);
  const end = last?.kind === "turnEnd" ? last : undefined;
  const title = useEmberStore(({ board }) => board?.status.threadId === threadId ? board.requests?.find((r) => r.itemId === entry.key)?.title : undefined);
  const models = useModelChoices();
  const [open, setOpen] = useState(false);
  const details = useId();
  const group = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!open) return;
    const el = group.current;
    const scroll = el?.closest("[data-scroll-root]");
    if (!el || !scroll) return;
    const row = el.getBoundingClientRect();
    const box = scroll.getBoundingClientRect();
    scroll.scrollTop += Math.max(0, Math.min(row.top - box.top, row.bottom - box.bottom));
  }, [open]);
  const summary = useThreadStore((s) => {
    const log = s.logs[threadId];
    if (!log) return "";
    const items = entry.ids.flatMap((id) => log.byId[id] ?? []);
    return workSummary(items, (id) => useThreadsStore.getState().byId[id]?.name ?? "");
  });
  const failed = end?.isError || end?.interrupted || entry.steps.some((n) => n.type === "note" && n.kind === "error");
  const Icon = failed ? CircleAlert : end || entry.to !== null ? CheckCircle2 : Clock;
  const prompt = initial?.kind === "user" && !initial.wake ? promptCopyText(parseUserMessage(initial.text, initial.composerText, initial.attachments)) : "";
  const heading = title || prompt || summary || "Ember";
  const status = end?.interrupted ? "Interrupted" : failed ? "Failed" : live ? "Working" : "";
  const start = entry.from ?? initial?.createdAtMs ?? null;
  const stop = entry.to ?? end?.createdAtMs ?? null;
  const duration = entry.from === null && end ? end.durationMs : start !== null && stop !== null ? stop - start : 0;
  const caption = [status, summary !== heading && summary, tookText(duration)].filter(Boolean).join(" · ");
  const total = end && entry.from !== null && tookText(end.durationMs);
  const info = [entry.steps.length && (entry.steps.length === 1 ? "1 step" : String(entry.steps.length) + " steps"),
    end && turnCostLabel(end.turnCostUsd), end?.model && canonicalModelName(models, end.model),
    total && total + " total",
    end?.createdAtMs && "Ended " + sentTime(end.createdAtMs)].filter(Boolean).join(" · ");
  const detail = initial?.kind === "user" && initial.wake ? initial.wake.title : !entry.steps.length ? prompt : "";
  return (
    <div ref={group} className="border-b border-cf-divider last:border-0">
      <button type="button" aria-expanded={open} aria-controls={open ? details : undefined}
        className="flex w-full cursor-pointer items-start gap-2 rounded-md p-2 text-left hover:bg-cf-control-hover focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-cf-focus"
        onClick={() => { setOpen(!open); }}>
        {live && !failed ? <StatusCircle tone="working" className="mt-0.5 size-4 shrink-0" aria-hidden /> :
          <Icon aria-hidden className={cn("mt-0.5 size-4 shrink-0 text-cf-text-muted", failed && "text-cf-error-text")} />}
        <span className="min-w-0 flex-1">
          <Tip label={heading} whenTruncated><span className="block truncate text-body-sm font-medium">{heading}</span></Tip>
          {caption && <span className={cn("mt-0.5 block text-caption-sm wrap-anywhere", failed && "text-cf-error-text")}>{caption}</span>}
        </span>
        <time className="shrink-0 text-caption-sm tabular-nums">{sentTime(start)}</time>
        <ChevronRight aria-hidden className={cn("mt-0.5 size-3.5 shrink-0 text-cf-text-muted", open && "rotate-90")} />
      </button>
      {open && (
        <div id={details} className="min-w-0 px-2 pb-2">
          {detail && <p className="selectable mb-1 text-caption wrap-anywhere">{detail}</p>}
          {entry.steps.map((step) => <TimelineRowView key={step.key} row={step} />)}
          {end?.errors.map((message, i) => <p key={i} className="selectable text-caption wrap-anywhere text-cf-error-text">{message}</p>)}
          {info && <p className="mt-1 text-caption-sm">{info}</p>}
        </div>
      )}
    </div>
  );
}

/** Read the resident log only while the popover is open. No second timeline,
 * scroll registration, worker watch or write to the chat's turn folds. */
function History({ threadId }: { threadId: string }) {
  const keys = useTimelineKeys(threadId);
  const { working, loaded, watchError } = useThreadActivity(threadId);
  const entries = useMemo(() => buildEmberActivity(keys.map(decodeTimelineKey)), [keys]);
  return (
    <>
      {watchError && <p role="alert" className="p-2 text-caption text-cf-error-text">{watchError}</p>}
      {!entries.length ? <p className="p-3 text-caption">{loaded ? "No activity yet." : "Loading activity…"}</p> :
        <VirtualStack items={entries} itemKey={(e) => e.key} estimate={60}
          render={(entry, i, count) => <Entry entry={entry} live={working && !entry.end && i === count - 1} />} />}
    </>
  );
}

/**
 * The resident log's turns over the chat, opened from the header's ⋯ menu (EmberMore). It hangs
 * from that menu's button: `children` draws it, passing it through `anchor`. Reading it leaves the
 * composer as it was: the keyboard goes back there, its caret in place.
 */
export function EmberActivity({ threadId, open, onOpenChange, returnTo, children }: {
  threadId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the keyboard goes back to when it closes (the composer it was in); the anchor without one. */
  returnTo: () => HTMLElement | null;
  children: (anchor: (button: ReactElement) => ReactElement) => ReactNode;
}) {
  // Positioned within the chat's pane.
  const [boundary, setBoundary] = useState<Element | null>(null);
  const button = useRef<HTMLElement | null>(null);
  const anchorRef = useCallback((el: HTMLElement | null) => {
    button.current = el;
    setBoundary(el?.closest("[data-thread-id]") ?? null);
  }, []);
  const anchor = useCallback((b: ReactElement) => <PopoverAnchor asChild ref={anchorRef}>{b}</PopoverAnchor>, [anchorRef]);
  const scroller = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      {children(anchor)}
      <PopoverContent align="start" collisionBoundary={boundary} collisionPadding={8} aria-label="Activity" data-keys-local=""
        className="cf-thread flex max-h-[min(32rem,var(--radix-popover-content-available-height))] w-[min(26rem,var(--radix-popover-content-available-width))] flex-col"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          previous.current = returnTo() ?? button.current;
          const el = scroller.current;
          if (el) {
            // Radix sets the available height when it positions the portal.
            requestAnimationFrame(() => { el.scrollTop = el.scrollHeight; });
            el.focus({ preventScroll: true });
          }
        }}
        onInteractOutside={() => { previous.current = null; }}
        onCloseAutoFocus={(e) => {
          if (!previous.current?.isConnected || previous.current === document.body) return;
          e.preventDefault();
          previous.current.focus({ preventScroll: true });
        }}>
        <div className="flex shrink-0 items-center gap-2 border-b border-cf-divider py-2 pr-2 pl-4">
          <Activity aria-hidden className="size-4 text-cf-text-muted" />
          <h2 className="flex-1 text-subheading">Activity</h2>
          <Button type="button" variant="ghost" size="icon-xs" aria-label="Close activity" onClick={() => { onOpenChange(false); }}><X aria-hidden /></Button>
        </div>
        <div ref={scroller} tabIndex={0} data-scroll-root="" className="min-h-0 overflow-y-auto overscroll-contain p-1.5 outline-none">
          <History threadId={threadId} />
        </div>
      </PopoverContent>
    </Popover>
  );
}
