import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { Loader2, MessageCircleQuestionMark, ShieldAlert } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { PlaceIcon } from "@/components/sidebar/SidebarRow";
import { RequestDetails } from "@/components/thread/RequestDetails";
import { useThreadPlace } from "@/components/thread/useThreadPlace";
import { askerName, askTitle, passedUpLine } from "@/lib/passUp";
import { statusLine } from "@/lib/statusLine";
import { statusBadge } from "@/lib/statusRegistry";
import { questionsOf } from "@/lib/threadRequest";
import { quickCommand } from "@/lib/needsAsk";
import { cn } from "@/lib/utils";
import { dismissNeedsCard, goToNeedsThread, openNeedsPopup, rehoverNeedsAnchor, requestOpen, useAskView, useNeedsStore } from "@/stores/needs";
import { respondThread } from "@/stores/threadActions";
import { useThreadsStore } from "@/stores/threads";
import "@/components/thread/thread.css";

/**
 * The thread the ask comes from: its place's icon and the project (or "No project") muted on one
 * line, its name on its own under it. No dot between them: they are two things, not one title.
 */
function ThreadOf({ threadId }: { threadId: string }) {
  const { project, noProject, set, inFolder } = useThreadPlace(threadId);
  const name = useThreadsStore((s) => s.byId[threadId]?.name ?? "");
  return (
    <div className="grid min-w-0 gap-0.5 text-body-sm" data-testid="needs-card-thread">
      <span className="flex min-w-0 items-center gap-1.5 text-cf-text-muted" data-testid="needs-card-place">
        <PlaceIcon id={threadId} noProject={noProject} set={set !== null} />
        <span className="min-w-0 truncate">{noProject ? "No project" : inFolder ? set : project}</span>
      </span>
      <span className="min-w-0 truncate font-medium text-cf-text" data-testid="needs-card-name">{name || threadId}</span>
    </div>
  );
}

/** The last line Claude wrote before the ask, quoted. */
function Context({ text }: { text: string }) {
  if (!text) return null;
  return (
    <p className="mt-3 border-l-2 pl-2 text-body-sm text-cf-text-muted selectable" data-testid="needs-card-context">
      “{text}”
    </p>
  );
}

function GoToThread({ threadId, anchor, requestId }: { threadId: string; anchor: string; requestId: string | undefined }) {
  return (
    <button
      type="button"
      className="btn ghost"
      data-testid="needs-card-go"
      onClick={() => {
        dismissNeedsCard(anchor);
        goToNeedsThread(threadId, requestId);
      }}
    >
      Go to thread
    </button>
  );
}

/**
 * The card's body: the ask by kind, the thread, the context, the actions. `requestId` is a Needs
 * you line's request: the card shows that one, not the oldest.
 */
export function NeedsCardBody({ threadId, anchor, read = true, requestId = null }: { threadId: string; anchor: string; read?: boolean; requestId?: string | null }) {
  const ask = useAskView(threadId, read, requestId);
  // A worker's request passed up: its paths are the worker's.
  const pathsOf = ask.pending?.fromThreadId || threadId;
  const cwd = useThreadsStore((s) => s.byId[pathsOf]?.worktreePath ?? "");
  const line = useThreadsStore(useShallow((s) => statusLine(s.byId[threadId])));
  const { pending, request } = ask;
  const question = pending?.question ?? false;
  // A worker's question its lead (this thread) passed up: titled with the worker's name.
  const from = pending?.fromThreadId ?? "";
  const fromName = useThreadsStore((s) => (from ? s.byId[from]?.name : undefined));
  // A line's card is one of the lines on screen: no "+N more" there.
  const more = ask.count > 1 && requestId === null ? (
    <span className="chip muted" data-testid="needs-card-more">
      +{ask.count - 1} more
    </span>
  ) : null;

  const root = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  const quick = request && !question && quickCommand(request);
  const clippedNow = (card: HTMLElement) => card.scrollHeight > card.clientHeight + 1 || card.scrollWidth > card.clientWidth + 1;
  // A short command can still be clipped beside a narrow pane or at high zoom.
  useLayoutEffect(() => {
    const body = root.current;
    const card = body?.parentElement;
    if (!body || !card || !quick) return;
    const measure = () => { setClipped(clippedNow(card)); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(body);
    observer.observe(card);
    return () => { observer.disconnect(); };
  }, [quick, request]);
  const allow = () => {
    const card = root.current?.parentElement;
    if (!request || !card || !quick || clipped || clippedNow(card)) return;
    if (!requestOpen(threadId, request.requestId)) return;
    dismissNeedsCard(anchor);
    void respondThread(threadId, request.requestId, "allow");
  };
  const review = (deny: boolean) => {
    if (pending && !requestOpen(threadId, pending.requestId)) return;
    openNeedsPopup(threadId, anchor, pending?.requestId ?? null, deny);
  };

  // Not read yet: the button says "questions", as a question may come with more.
  const questionCount = question && request ? questionsOf(request.inputJson).length : 0;
  let head: ReactNode;
  let body: ReactNode;
  if (pending && question) {
    const questions = request ? questionsOf(request.inputJson) : [];
    head = (
      <>
        <MessageCircleQuestionMark aria-hidden />
        <span>{askTitle(from ? askerName(from, fromName, request?.passedUp?.name) : null, questions.length)}</span>
        {more}
      </>
    );
    const passed = from ? (
      <p className="pend-sub text-body-sm text-cf-text-muted" data-testid="needs-card-passed-up">
        {passedUpLine(request?.passedUp)}
      </p>
    ) : null;
    body = (
      <>
        {passed}
        {questions.length > 0 ? (
          questions.map((q, i) => (
            <div key={i} className="q-text selectable" data-testid="needs-card-question">
              {q.header && <span className="q-hdr">{q.header}</span>} {q.question}
              {q.options.length > 0 && <span className="mt-0.5 block text-body-sm text-cf-text-muted">{q.options.map((o) => o.label).join(" · ")}</span>}
            </div>
          ))
        ) : (
          <div className="q-text selectable" data-testid="needs-card-question">
            {pending.summary}
          </div>
        )}
      </>
    );
  } else if (pending && request) {
    head = null;
    body = <RequestDetails r={request} threadId={threadId} cwd={cwd} preview more={more} />;
  } else if (pending) {
    // Not known (yet): the summary at most, never Allow or Deny under a command not shown whole.
    head = (
      <>
        <ShieldAlert aria-hidden />
        <span>Claude asks for permission</span>
        <span className="chip tool" data-testid="needs-card-tool">
          {pending.toolName}
        </span>
        {more}
      </>
    );
    body =
      ask.state === "loading" ? (
        <p className="mt-2 flex items-center gap-1.5 text-body-sm text-cf-text-muted" role="status" data-testid="needs-card-loading">
          <Loader2 className="size-3.5 animate-spin" aria-hidden />
          Reading the request…
        </p>
      ) : (
        <>
          <div className="cmdbox selectable" data-testid="needs-card-target" data-kind="summary">
            {pending.summary}
          </div>
          <p className="text-body-sm text-cf-text-muted" data-testid="needs-card-unavailable">
            {ask.state === "failed" ? "The full request could not be read." : "The full request is not among the thread's latest items."} Open it to see it whole.
          </p>
        </>
      );
  } else {
    // An ask with no request (a woken snooze): its status, then the thread.
    const badge = statusBadge(line);
    const Icon = badge.icon ?? ShieldAlert;
    head = (
      <>
        <Icon aria-hidden />
        <span>{badge.word || "Needs you"}</span>
      </>
    );
    body = line.detail ? <div className="q-text">{line.detail}</div> : null;
  }

  return (
    <div
      ref={root}
      className="cf-thread cf-needs-card"
      data-testid="needs-card-body"
      data-thread-id={threadId}
      data-ask={pending ? (question ? "question" : "permission") : "other"}
      data-ask-state={ask.state}
      data-request-id={request?.requestId}
    >
      <div className="border-b px-3.5 py-2"><ThreadOf threadId={threadId} /></div>
      <div className={cn("pend", question ? "ask" : "perm")}>
        {head && <div className="pend-h">{head}</div>}
        {body}
        {/* A request of the app's says what it is for itself: the last line Claude wrote is about something else (a worker's, its lead's). */}
        {!request?.app && <Context text={ask.context} />}
        <div className="acts mt-3" key={pending?.requestId}>
          <GoToThread threadId={threadId} anchor={anchor} requestId={pending?.requestId} />
          {quick ? (
            <>
              <button type="button" className="btn ghost ml-auto" data-testid="needs-card-open" onClick={() => { review(false); }}>Review…</button>
              <button type="button" className="btn ghost" data-testid="needs-card-deny" onClick={() => { review(true); }}>Deny…</button>
              {/* Keep its footprint so hiding the action cannot make the card fit and re-enable it. */}
              <button type="button" className={cn("btn primary", clipped && "invisible")} disabled={clipped} data-testid="needs-card-allow" onClick={allow}>
                Allow once
              </button>
            </>
          ) : (
            <button type="button" className="btn primary ml-auto" data-testid="needs-card-open" onClick={() => { review(false); }}>
              {question ? (questionCount === 1 ? "Answer question" : "Answer questions") : !request ? "Open…" : request.toolName === "Bash" ? "Review full command" : "Review request"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

interface NeedsHoverCardProps {
  threadId: string;
  /** A Needs you line's request: the card shows it rather than the oldest (NeedsCardBody). */
  requestId?: string | null;
  /** Which anchor this is ("sidebar:<id>", "strip:<pane>"): the popup it opens shuts its card until it is hovered again. */
  anchor: string;
  /** Open without the pointer: the anchor has the keyboard's focus (the sidebar list's cursor). */
  keyboardOpen?: boolean;
  /** False keeps it shut (the row's context menu is open). */
  enabled?: boolean;
  side?: "right" | "top" | "bottom" | "left";
  align?: "start" | "center" | "end";
  children: ReactNode;
}

/**
 * Marks a Needs you line and its own card. A card whose anchor holds lines stays shut while the
 * pointer is on one of them or in a line's card: the line's card shows instead. React's pointer
 * events reach the row through the line card's portal, so the row sees the pointer there too.
 */
export const NEEDS_LINE_ZONE = "data-needs-line-zone";

/** A card's open and close delay (Radix's): the pointer crosses the gap into the card within it. */
const LINE_CARD_DELAY = 200;

/** The line zone the pointer is over, below `anchor` (never the anchor itself). */
function lineZoneUnder(target: EventTarget, anchor: Element): boolean {
  const zone = target instanceof Element ? target.closest(`[${NEEDS_LINE_ZONE}]`) : null;
  return zone !== null && zone !== anchor;
}

/** A line card sits inside its row in React's tree: its presses, keys and menus stay in it, never the row's (open, drag, rename, menu). */
const stop = (e: { stopPropagation: () => void }) => {
  e.stopPropagation();
};

/** The card around its anchor (the trigger, `children`): hovering anywhere on it, or focusing it, opens it. */
export function NeedsHoverCard({ threadId, requestId = null, anchor, keyboardOpen = false, enabled = true, side = "right", align = "start", children }: NeedsHoverCardProps) {
  const [hover, setHover] = useState(false);
  const [onLine, setOnLine] = useState(false);
  // Off a line, the row's card waits out the line card's close delay: never two cards at once.
  const offLine = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lineZone = (under: boolean) => {
    // Already leaving: crossing more of the row does not restart the wait.
    if (!under && offLine.current !== null) return;
    if (offLine.current !== null) clearTimeout(offLine.current);
    offLine.current = null;
    if (under) setOnLine(true);
    else if (onLine)
      offLine.current = setTimeout(() => {
        offLine.current = null;
        setOnLine(false);
      }, LINE_CARD_DELAY);
  };
  useEffect(
    () => () => {
      if (offLine.current !== null) clearTimeout(offLine.current);
    },
    [],
  );
  const dismissed = useNeedsStore((s) => s.dismissed === anchor);
  const popupOpen = useNeedsStore((s) => s.popup !== null);
  // Opening a line's popup can unmount its card before the row gets a pointer leave.
  // Don't let that stale hover cover the draft after Go to thread.
  if (popupOpen && hover) setHover(false);
  const open = enabled && (hover || keyboardOpen) && !onLine && !dismissed && !popupOpen;
  const nested = requestId !== null;
  return (
    <HoverCard open={open} onOpenChange={setHover} openDelay={LINE_CARD_DELAY} closeDelay={LINE_CARD_DELAY}>
      <HoverCardTrigger
        asChild
        onPointerEnter={() => {
          rehoverNeedsAnchor(anchor);
        }}
        onPointerOver={(e) => {
          lineZone(lineZoneUnder(e.target, e.currentTarget));
        }}
        onPointerLeave={() => {
          lineZone(false);
        }}
        // A press on the anchor acts (opens the thread or the popup): the card goes until the next hover.
        onPointerDown={() => {
          setHover(false);
        }}
      >
        {children}
      </HoverCardTrigger>
      <HoverCardContent
        side={side}
        align={align}
        // Within the room Radix measures beside the row: at 200% zoom the room right of the
        // sidebar can be under 320px.
        className="w-[min(450px,var(--radix-hover-card-content-available-width))] max-w-none overflow-y-auto overscroll-contain p-0 max-h-[min(560px,var(--radix-hover-card-content-available-height))]"
        data-testid="needs-card"
        data-thread-id={threadId}
        data-anchor={anchor}
        data-request-id={requestId ?? undefined}
        {...(nested ? { [NEEDS_LINE_ZONE]: "", onClick: stop, onPointerDown: stop, onDoubleClick: stop, onContextMenu: stop, onKeyDown: stop } : {})}
      >
        <NeedsCardBody threadId={threadId} anchor={anchor} requestId={requestId} />
      </HoverCardContent>
    </HoverCard>
  );
}
