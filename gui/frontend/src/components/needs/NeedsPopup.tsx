import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronDown, ChevronRight, ChevronUp, X } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { PlaceIcon } from "@/components/sidebar/SidebarRow";
import { InlineThread } from "@/components/thread/InlineThread";
import { RequestPanel } from "@/components/thread/PendingPrompt";
import { useRequestSteps } from "@/components/thread/useRequestSteps";
import { ThreadContext } from "@/components/thread/context";
import { useThreadPlace } from "@/components/thread/useThreadPlace";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { closeNeedsPopup, goToNeedsThread, useNeedsStore } from "@/stores/needs";
import { startThreadWatch, useThreadPending, useThreadStore, useThreadWatch } from "@/stores/thread";
import { useThreadsStore } from "@/stores/threads";
import "@/components/thread/thread.css";

export function NeedsPopup() {
  const threadId = useNeedsStore((s) => s.popup);
  const exists = useThreadsStore((s) => threadId !== null && threadId in s.byId);
  const open = threadId !== null && exists;
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) closeNeedsPopup();
      }}
    >
      {open && <PopupContent key={threadId} threadId={threadId} />}
    </Dialog>
  );
}

/** The popup's crumb: the place and the project, then the thread's name as the dialog's title. */
function Crumb({ threadId }: { threadId: string }) {
  const { project, noProject, set, inFolder } = useThreadPlace(threadId);
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      <span className="flex shrink-0 items-center gap-1.5 text-body text-cf-text-muted">
        <PlaceIcon id={threadId} noProject={noProject} set={set !== null} />
        {noProject ? "No project" : inFolder ? set : project}
      </span>
      <ChevronRight className="size-3.5 shrink-0 text-cf-icon-muted" aria-hidden />
      <Tip label={name || threadId} whenTruncated>
        <DialogTitle className="min-w-0 truncate text-heading" data-testid="needs-popup-title">
          {name || threadId}
        </DialogTitle>
      </Tip>
    </span>
  );
}

/** Context shares the visible thread's watch. Skip tool output and private agent transcripts. */
function RecentMessages({ threadId }: { threadId: string }) {
  const messages = useThreadStore(useShallow((s) => {
    const log = s.logs[threadId];
    if (!log) return [];
    const lines = [];
    for (let i = log.order.length - 1; i >= 0 && lines.length < 4; i--) {
      const item = log.byId[log.order[i] ?? ""];
      if (!item || item.parentToolUseId) continue;
      if ((item.kind === "text" && !item.apiError) || (item.kind === "user" && !item.wake && !item.resumeNote)) {
        if (item.text.trim()) lines.push(item);
      }
    }
    return lines.reverse();
  }));
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);
  return (
    <div className="needs-recent selectable text-body-sm" data-testid="needs-recent" ref={ref} role="region" aria-label="Recent messages" tabIndex={0}>
      {messages.length === 0 && <p>No recent messages.</p>}
      {messages.map((m) => (
        <p key={m.id}>
          <b>{m.kind === "text" ? "Claude" : m.from ? "Thread" : "You"}</b>
          <span>{m.text}</span>
        </p>
      ))}
    </div>
  );
}

/** Center the first loaded request. The footer then stays at that y coordinate:
 * the body can grow above it and the optional conversation grows below it. */
function useDialogPosition(root: HTMLDivElement | null, ready: boolean, recent: boolean) {
  const gap = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!root || !ready) return;
    const messages = root.querySelector<HTMLElement>(".needs-recent");
    const place = () => {
      if (gap.current === null) {
        root.style.removeProperty("--request-gap");
        const height = root.offsetHeight - (messages?.offsetHeight ?? 0);
        gap.current = (window.innerHeight - height) / 2;
      }
      root.style.setProperty("--request-gap", `${String(gap.current)}px`);
      root.style.setProperty("--recent-height", `${String(messages?.offsetHeight ?? 0)}px`);
    };
    const resize = () => {
      gap.current = null;
      place();
    };
    place();
    const observer = new ResizeObserver(place);
    if (messages) observer.observe(messages);
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
      observer.disconnect();
    };
  }, [root, ready, recent]);
}

function PopupContent({ threadId }: { threadId: string }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const [recent, setRecent] = useState(false);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  const leaving = useRef(false);
  // Wait for the daemon's pending list, including the final response in flight.
  // A failed send keeps this dialog and its draft on screen.
  const pending = useThreadPending(threadId);
  const asked = useNeedsStore((s) => s.popupRequest);
  const deny = useNeedsStore((s) => s.popupDeny);
  const target = useMemo(() => asked ? { requestId: asked } : null, [asked]);
  const steps = useRequestSteps(pending, target);
  const { current } = steps;
  const hasAsk = steps.slots.length > 0;
  useEffect(() => {
    if (hasAsk && !current) closeNeedsPopup();
  }, [current, hasAsk]);
  useEffect(() => hasAsk ? startThreadWatch(threadId) : undefined, [threadId, hasAsk]);
  const cwd = useThreadsStore((s) => s.byId[threadId]?.worktreePath ?? "");
  const ctx = useMemo(() => ({ threadId, cwd }), [threadId, cwd]);
  const ready = useThreadStore((s) => !!steps.pending && !!s.logs[threadId]?.byId[steps.pending.itemId]);
  const { error } = useThreadWatch(threadId);
  useDialogPosition(root, ready, recent);
  useLayoutEffect(() => {
    if (!root || !ready) return;
    if (document.activeElement !== root && document.activeElement !== document.body && root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>(".pend")?.focus({ preventScroll: true });
  }, [root, ready]);
  const go = (
    <Button variant="outline" size="sm" className="needs-go" data-testid="needs-popup-go" onClick={() => {
      leaving.current = true;
      goToNeedsThread(threadId, current ?? undefined);
    }}>
      Go to thread <ArrowUpRight aria-hidden />
    </Button>
  );
  const Chevron = recent ? ChevronUp : ChevronDown;
  const toggle = (
    <button type="button" className="needs-toggle text-body-sm" data-testid="needs-recent-toggle" aria-expanded={recent} onClick={() => {
      setRecent(!recent);
      root?.querySelector<HTMLElement>(".pend")?.focus({ preventScroll: true });
    }}>
      <Chevron className="size-3.5" aria-hidden />Recent messages
    </button>
  );
  return (
    <DialogContent ref={setRoot} aria-describedby={undefined} size="sheet"
      className={hasAsk ? "cf-thread needs-dialog" : "h-[min(900px,calc(100vh-80px))] w-[min(980px,calc(100vw-96px))]"}
      data-testid="needs-popup" data-loading={hasAsk && !ready || undefined} data-thread-id={threadId} data-request-id={current ?? undefined}
      onKeyDown={steps.onKeyDown}
      onOpenAutoFocus={(e) => {
        remember();
        e.preventDefault();
        if (e.currentTarget instanceof HTMLElement && !e.currentTarget.contains(document.activeElement)) {
          e.currentTarget.focus({ preventScroll: true });
        }
      }}
      onCloseAutoFocus={(e) => {
        if (leaving.current) e.preventDefault();
        else onCloseAutoFocus(e);
      }}
      onEscapeKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || root?.querySelector("[data-review]")) e.preventDefault();
      }}>
      <div className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 pl-4">
        <Crumb threadId={threadId} />
        {!hasAsk && go}
        <Tip label="Close" side="bottom">
          <DialogClose asChild>
            <Button variant="ghost" size="icon-sm" aria-label="Close" data-testid="needs-popup-close"><X /></Button>
          </DialogClose>
        </Tip>
      </div>
      {hasAsk ? (
        <ThreadContext.Provider value={ctx}>
          {!ready && error && <p role="alert" className="px-4 pt-2 text-body-sm text-cf-error-text">{error}</p>}
          <RequestPanel steps={steps} back={closeNeedsPopup} deny={deny && current === asked} left={toggle} right={go} />
          {recent && <RecentMessages threadId={threadId} />}
        </ThreadContext.Provider>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
          <InlineThread threadId={threadId} />
        </div>
      )}
    </DialogContent>
  );
}
