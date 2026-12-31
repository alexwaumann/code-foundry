import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, ChevronRight, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Tip } from "@/components/ui/tooltip";
import { PlaceIcon } from "@/components/sidebar/SidebarRow";
import { InlineThread } from "@/components/thread/InlineThread";
import { RequestPanel, type RequestFrame } from "@/components/thread/PendingPrompt";
import { useRequestSteps } from "@/components/thread/useRequestSteps";
import { ThreadContext } from "@/components/thread/context";
import { useThreadPlace } from "@/components/thread/useThreadPlace";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { closeNeedsPopup, dismissNeedsPopup, goToNeedsThread, useNeedsStore } from "@/stores/needs";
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
        if (!o) dismissNeedsPopup();
      }}
    >
      {open && <PopupContent key={threadId} threadId={threadId} />}
    </Dialog>
  );
}

/** The thread sheet's crumb (a thread with nothing to ask): the place and the project, then the thread's name as the dialog's title. */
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

/**
 * The line under a request's title: the thread's name, and its project. The popup comes up over
 * anything, so both say where the request is from; a long name gives way, never the project.
 */
function ThreadLine({ threadId }: { threadId: string }) {
  const { project, noProject, set, inFolder } = useThreadPlace(threadId);
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  const where = noProject ? "" : inFolder ? set : project;
  return (
    <p className="flex min-w-0 flex-1 text-body-sm text-cf-text-muted" data-testid="needs-popup-thread">
      <Tip label={name || threadId} whenTruncated>
        <span className="min-w-0 truncate">{name || threadId}</span>
      </Tip>
      {where && <span className="shrink-0 whitespace-pre">{` in ${where}`}</span>}
    </p>
  );
}

/** Center the first loaded request. Its buttons then stay at that y coordinate: the body can grow above them. */
function useDialogPosition(root: HTMLDivElement | null, ready: boolean) {
  const gap = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (!root || !ready) return;
    const place = () => {
      if (gap.current === null) {
        root.style.removeProperty("--request-gap");
        gap.current = (window.innerHeight - root.offsetHeight) / 2;
      }
      root.style.setProperty("--request-gap", `${String(gap.current)}px`);
    };
    const resize = () => {
      gap.current = null;
      place();
    };
    place();
    window.addEventListener("resize", resize);
    return () => {
      window.removeEventListener("resize", resize);
    };
  }, [root, ready]);
}

function PopupContent({ threadId }: { threadId: string }) {
  const [root, setRoot] = useState<HTMLDivElement | null>(null);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  const leaving = useRef(false);
  // Wait for the daemon's pending list, including the final response in flight.
  // A failed send keeps this dialog and its draft on screen.
  const pending = useThreadPending(threadId);
  const asked = useNeedsStore((s) => s.popupRequest);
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
  useDialogPosition(root, ready);
  useLayoutEffect(() => {
    if (!root || !ready) return;
    if (document.activeElement !== root && document.activeElement !== document.body && root.contains(document.activeElement)) return;
    root.querySelector<HTMLElement>(".pend-stack [data-compose-stop]")?.focus({ preventScroll: true });
  }, [root, ready]);
  const goTo = () => {
    leaving.current = true;
    goToNeedsThread(threadId, current ?? undefined);
  };
  // The request's own card, as a dialog: the question is the title, the thread the line under it,
  // Go to thread at the start of the buttons and Not now (the request stays) before the card's own.
  const frame: RequestFrame = {
    Title: DialogTitle,
    sub: <ThreadLine threadId={threadId} />,
    start: (
      <button type="button" className="btn ghost" data-testid="needs-popup-go" onClick={goTo}>
        Go to thread
      </button>
    ),
    notNow: (
      <button type="button" className="btn ghost" data-testid="needs-popup-not-now" onClick={dismissNeedsPopup}>
        Not now
      </button>
    ),
  };
  return (
    // With a request it is a dialog in the frame, for the frame's keys: ⌘Enter presses the request's main
    // button, plain Enter nothing. Its look stays the card's own (thread.css .needs-dialog).
    <DialogContent ref={setRoot} aria-describedby={undefined} size="sheet" {...(hasAsk && { width: 560 as const })}
      className={hasAsk ? "cf-thread needs-dialog p-0" : "h-[min(900px,calc(100vh-80px))] w-[min(980px,calc(100vw-96px))]"}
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
      {hasAsk ? (
        <ThreadContext.Provider value={ctx}>
          {!ready && error && <p role="alert" className="px-4 pt-2 text-body-sm text-cf-error-text">{error}</p>}
          <RequestPanel steps={steps} back={dismissNeedsPopup} frame={frame} />
        </ThreadContext.Provider>
      ) : (
        <>
          <div className="flex h-11 shrink-0 items-center gap-2 border-b pr-2 pl-4">
            <Crumb threadId={threadId} />
            <Button variant="outline" size="sm" data-testid="needs-popup-go" onClick={goTo}>
              Go to thread <ArrowUpRight aria-hidden />
            </Button>
            <Tip label="Close" side="bottom">
              <DialogClose asChild>
                <Button variant="ghost" size="icon-sm" aria-label="Close" data-testid="needs-popup-close"><X /></Button>
              </DialogClose>
            </Tip>
          </div>
          <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <InlineThread threadId={threadId} />
          </div>
        </>
      )}
    </DialogContent>
  );
}
