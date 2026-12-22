import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { Loader2, SquareKanban } from "lucide-react";
import { CiteLayer } from "@/components/thread/cite/CiteLayer";
import { FindBar } from "@/components/thread/find/FindBar";
import { FindLayer } from "@/components/thread/find/FindLayer";
import { useElementHeight, useThreadActivity } from "@/components/thread/activity";
import { PathPlaceContext, ThreadContext } from "@/components/thread/context";
import { ComposerRow } from "@/components/thread/ComposerRow";
import { ThreadComposer } from "@/components/thread/ThreadComposer";
import { useTimelineBridge } from "@/components/thread/timelineBridge";
import { Button } from "@/components/ui/button";
import { Tip } from "@/components/ui/tooltip";
import { PaneHeader } from "@/components/window/PaneHeader";
import { readFeedback } from "@/lib/emberFeedback";
import type { SentMessage } from "@/lib/failedPrompt";
import { restoreFeedback } from "@/stores/emberFeedback";
import { promptDraft, type EmberMemoryEntry } from "@/lib/emberMemory";
import { projectPlace, type ProjectRoot } from "@/lib/pathChips";
import { cn } from "@/lib/utils";
import type { Draft } from "@/stores/compose";
import { holdEmberBoard, useEmberEnabled, useEmberResetId, useFlameState, useHeaderDot, useHeaderSummary, useWaitingThreads, useWorkingThreads } from "@/stores/ember";
import { openEmberSettings, toggleEmberBoard, useEmberBoardShown } from "@/stores/emberPanel";
import { useAskStrip } from "@/shell/askStrip";
import { useCurrentTarget } from "@/shell/host";
import { useShellPane } from "@/shell/paneContext";
import { useProjectsStore } from "@/stores/projects";
import { useThreadFindOpen } from "@/stores/threadFind";
import { useThreadsStore } from "@/stores/threads";
import { PaneOverlay } from "@/components/thread/InlineHtml";
import { FocusBar, FocusCrumb } from "./EmberFocus";
import { EmberFocusContext, useEmberFocus } from "./useEmberFocus";
import { EmberAgendaHost, FollowUpClock } from "./EmberAgendaHost";
import { EmberPreview } from "./EmberPreview";
import { EmberTimeline } from "./EmberTimeline";
import { Flame } from "./Flame";
import { EmberPlace } from "./place/EmberPlace";
import { noteEdit, noteSent } from "./place/ember";
import { HeaderSparks } from "./EmberSparks";
import { EmberWelcome } from "./EmberWelcome";
import { EmberArchiveLink } from "./EmberArchive";
import { RememberPrompt } from "./EmberMemory";
import { EmberMore } from "./EmberMore";
import { ReplyToMessage } from "./EmberReply";
import { replyWith } from "./replyWith";
import { takeBoardReply } from "./boardReply";
import { EmberRecap } from "./EmberVisit";
import { dismissEmberSince } from "@/stores/emberSince";
import { EmberAsk } from "./EmberAsk";
import { useEmberSelected } from "./useEmberSelected";
import "@/components/thread/thread.css";

const PLACEHOLDER = "Tell Ember what you want done…";
const BUSY_PLACEHOLDER = "Tell Ember more; it reads it mid-turn…";

/** A header toggle: muted text, the accent background while on. */
const TOGGLE = "gap-1.5 px-2 text-label font-medium text-cf-text-muted [--wails-draggable:no-drag] [&_svg]:size-3.5";
const TOGGLE_ON = "bg-cf-control-hover text-cf-text hover:bg-cf-control-hover dark:bg-cf-control-hover/50";

/**
 * "1 needs you · 2 threads working · 1 blocked · 1 queued" from the board, with an amber
 * dot while something waits on the user, a sky one while workers run; "Off" while Ember is off.
 */
function HeaderStatus({ enabled }: { enabled: boolean }) {
  const summary = useHeaderSummary();
  const dot = useHeaderDot();
  return (
    <span className="flex min-w-0 shrink items-center gap-1.5 px-1 text-caption whitespace-nowrap text-cf-text-muted" data-testid="ember-header-status">
      {enabled && dot === "sky" && <span className="size-1.5 shrink-0 rounded-full bg-cf-info shadow-[0_0_0_2px_color-mix(in_oklab,var(--cf-info)_25%,transparent)]" data-dot="sky" aria-hidden />}
      {enabled && dot === "amber" && <span className="size-1.5 shrink-0 rounded-full bg-cf-warning" data-dot="amber" aria-hidden />}
      <span className="truncate">{enabled ? summary || "Nothing in progress" : "Off"}</span>
    </span>
  );
}

/** In the composer's place while Ember is off: the daemon refuses a message then (docs/notes/fuzz-daemon-rules.md). */
function EmberOff() {
  return (
    <div className="flex items-center justify-between gap-3 rounded-lg border bg-cf-surface-raised px-4 py-3" data-testid="ember-off">
      <p className="text-body text-cf-text-muted">Ember is off.</p>
      <Button type="button" variant="outline" size="sm" onClick={openEmberSettings}>
        Open Ember settings
      </Button>
    </div>
  );
}

/**
 * The Board button: "Board · 2 need you" (amber) while workers wait on the user, else
 * "Board · 7 working", else "Board". In a narrow pane the word Board goes and the icon and the
 * status stay (ember.css).
 */
function BoardButton() {
  const panelKey = useCurrentTarget();
  const shown = useEmberBoardShown(panelKey);
  const needs = useWaitingThreads();
  const working = useWorkingThreads();
  const status = needs > 0 ? `${String(needs)} ${needs === 1 ? "needs" : "need"} you` : working > 0 ? `${String(working)} working` : "";
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      className={cn(TOGGLE, "cf-ember-board-button min-w-0 text-cf-text", shown && TOGGLE_ON)}
      aria-pressed={shown}
      aria-label={status ? "Board, " + status : "Board"}
      data-testid="ember-board-toggle"
      data-status={needs > 0 ? "needs" : working > 0 ? "working" : undefined}
      onMouseDown={(e) => {
        e.preventDefault();
      }}
      onClick={() => {
        toggleEmberBoard();
      }}
    >
      <SquareKanban aria-hidden />
      <span className={cn(status && "cf-ember-board-word")}>Board</span>
      {status && (
        <span className={cn("cf-ember-board-status ml-0.5 flex min-w-0 items-center gap-1.5 border-l border-cf-border-strong pl-2", needs > 0 ? "text-cf-warning-text" : "text-cf-text-muted")}
          data-testid="ember-board-status">
          {needs > 0 && <span className="mx-0.5 size-1.5 shrink-0 rounded-full bg-cf-warning ring-3 ring-cf-warning/15" aria-hidden />}
          <span className="truncate">{status}</span>
        </span>
      )}
    </Button>
  );
}

/** The ⋯ menu and the follow-up clock left of the flame, the Board button right of it, and between them the sparks of an Ember in `place`. */
function HeaderActions({ threadId, place, children }: { threadId: string; place: string; children: ReactNode }) {
  const enabled = useEmberEnabled();
  const left = useRef<HTMLSpanElement>(null);
  const right = useRef<HTMLSpanElement>(null);
  return (
    <span className="contents [--wails-draggable:no-drag]" data-testid="pane-actions">
      <span className="flex min-w-0 items-center gap-0.5" ref={left}>{children}</span>
      <HeaderSparks place={place} threadId={threadId} left={left} right={right} />
      <span className="flex min-w-0 items-center justify-end gap-0.5" ref={right}>
        {enabled && <BoardButton />}
      </span>
    </span>
  );
}

/**
 * A Board card's Reply made while this chat was not on screen (boardReply.ts) goes into the
 * composer a frame after it mounts: the editor StrictMode replays in dev is the one that stays then.
 */
function BoardReplyLanding({ threadId }: { threadId: string }) {
  useEffect(() => {
    const frame = requestAnimationFrame(() => { replyWith(threadId, takeBoardReply(threadId)); });
    return () => { cancelAnimationFrame(frame); };
  }, [threadId]);
  return null;
}

/** Every project's checkouts as "<project id> <path>" (a primitive list, so a git refresh does not re-render the chat). */
function useProjectRoots(): readonly string[] {
  return useProjectsStore(useShallow((s) => s.order.flatMap((id) => (s.byId[id]?.worktrees ?? []).map((w) => `${id} ${w.path}`))));
}

/**
 * Path chips in Ember's chat: Ember's own directory is no checkout, and the paths it
 * writes belong to whichever project it talks about, so only an absolute path under a
 * project's checkout is a chip (opening in that project); any other stays plain code.
 */
export function EmberPathPlace({ children }: { children: ReactNode }) {
  const keys = useProjectRoots();
  const resolve = useMemo(() => {
    const roots: ProjectRoot[] = keys.map((k) => ({ project: k.slice(0, k.indexOf(" ")), path: k.slice(k.indexOf(" ") + 1) }));
    return (path: string) => projectPlace(roots, path);
  }, [keys]);
  return <PathPlaceContext.Provider value={resolve}>{children}</PathPlaceContext.Provider>;
}

/**
 * Ember's chat in the content pane (docs/notes/ember-3-gui.md, ember-thread-parity.md): its
 * thread's Watch (ThreadPane's WatchedThread holds the stream) and turns, drawn as a
 * thread's (EmberTimeline: the thread's rows with Ember's layer), with its own header (the
 * flame, "Ember", the board's summary, the ⋯ menu and the Board button), empty state and path place,
 * then what ThreadBody has around its list (docs/notes/ember-thread-parity.md, PR 2): the
 * prompt rail, the row above the composer (ComposerRow: Working, Waiting on, Jump to bottom;
 * the snooze segment never shows, Ember is never snoozed), the short pane's ask strip, the
 * clipped body, the thread composer, the cite layer and the find bar. Not ThreadBody's
 * header, thread info card or setup row. Holds the board stream while shown. While Ember
 * is off the conversation stays readable, the header says Off and a note with a way to
 * its settings takes the composer's place.
 */
export function EmberBody({ threadId }: { threadId: string }) {
  useEffect(() => holdEmberBoard(), []);
  // A reset replaces the conversation under the same id. Recreate the pane's
  // Focus history, open drawers and editor undo stack, keeping the board holder.
  const resetId = useEmberResetId(threadId);
  return <EmberChat key={threadId + ":" + resetId} threadId={threadId} resetId={resetId} />;
}

function EmberChat({ threadId, resetId }: { threadId: string; resetId: string }) {
  const enabled = useEmberEnabled();
  const cwd = useThreadsStore((s) => s.byId[threadId]?.worktreePath ?? "");
  const flame = useFlameState(threadId);
  const place = useId();
  const composer = useId();
  const { loaded, empty, catchingUp, watchError, open, busy, working, timelineWorking, timelineStrips } = useThreadActivity(threadId);
  const [dockAttach, dockHeight] = useElementHeight();
  const bridge = useTimelineBridge();
  const focus = useEmberFocus(threadId, enabled, bridge);
  const prompt = focus.target ? "Reply to " + focus.target.title + "…" : "";
  const bodyRef = useRef<HTMLDivElement>(null);
  const dockEl = useRef<HTMLDivElement>(null);
  const dockRef = useCallback(
    (el: HTMLDivElement | null) => {
      dockEl.current = el;
      dockAttach(el);
    },
    [dockAttach],
  );
  const [remember, setRemember] = useState<EmberMemoryEntry | null>(null);
  // A message sent from Focus, or one quoting an earlier message from far up the chat, is shown where it
  // lands; the "New since" line has done its job once the user writes.
  const jumpOnSend = useCallback(() => { dismissEmberSince(threadId); bridge.jump(); }, [bridge, threadId]);
  const ctx = useMemo(() => ({
    threadId, cwd,
    recoverMessage: (message: SentMessage) => {
      const batch = readFeedback(threadId, message);
      return batch ? () => { restoreFeedback(batch); } : undefined;
    },
    promptAction: (id: string, text: string) => (
      <>
        <ReplyToMessage threadId={threadId} itemId={id} text={text} />
        <RememberPrompt onClick={() => { setRemember(promptDraft(id, text)); }} />
      </>
    ),
  }), [threadId, cwd]);
  const findOpen = useThreadFindOpen(threadId);
  // A shell pane too short for the full ask draws it as one line above the composer (shell/askStrip.ts), as a thread's does.
  const shellPane = useShellPane();
  // Its linked Board can have keyboard focus while Ember is still selected.
  const active = useEmberSelected(threadId);
  const welcome = enabled && loaded && empty && !working && open.length === 0;
  const [paneRef, height] = useElementHeight();
  const compact = height > 0 && height < 520;
  const summary = useHeaderSummary();
  function escape() {
    if ((!focus.taskId && !focus.target) || focus.busy || findOpen || document.querySelector('[role=menu][data-state=open], [data-slot=popover-content][data-state=open], [data-slot=select-content][data-state=open]')) return false;
    if (focus.target) focus.back();
    else focus.close();
    return true;
  }
  // A place for each draft: with another one in the composer Ember goes back up.
  const lookout = `${composer}:${focus.draftKey}`;
  const onEdit = (text: string) => { noteEdit(lookout, text); };
  const onSent = (sent: Draft) => {
    noteSent(lookout, sent, dockEl.current);
    jumpOnSend();
  };
  const askKey = open.map((p) => p.requestId).join(" ");
  const askStrip = useAskStrip(shellPane !== null && open.length > 0, bodyRef, dockEl, askKey);
  return (
    <ThreadContext.Provider value={ctx}>
      <EmberFocusContext.Provider value={focus}>
        <section className="cf-thread @container/ember flex min-h-0 min-w-0 flex-1 flex-col outline-none" tabIndex={-1}
          ref={paneRef} data-short={compact || undefined}
          aria-label="Ember" data-thread-id={threadId} data-testid="ember-pane" data-region="content"
          onKeyDown={(e) => {
            if (e.key !== "Escape" || e.defaultPrevented || e.nativeEvent.isComposing ||
                e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !(e.target instanceof Element) || !e.currentTarget.contains(e.target) ||
                e.target.closest("input,textarea,[role=dialog],[role=menu],[data-keys-local]") || !escape()) return;
            e.preventDefault();
            e.stopPropagation();
          }}>
          <EmberAgendaHost key={threadId} threadId={threadId} header={
          <PaneHeader className="cf-ember-header relative justify-between px-3" data-testid="thread-header"
            data-welcome={welcome || undefined} data-state={flame} style={{ height: "var(--ember-head, 82px)" }}>
            <Tip label={enabled ? summary : "Ember is off"}>
              <span className="absolute left-1/2 -translate-x-1/2" data-testid="ember-title">
                {!enabled ? (
                  <Flame state="idle" size="pane" still asleep />
                ) : loaded && !welcome && (
                  <span className="cf-ember-landing"><EmberPlace id={place} name="header" size="pane" state={flame} /></span>
                )}
                <span className={welcome || !loaded ? "text-label text-cf-text" : "sr-only"}>Ember</span>
              </span>
            </Tip>
            <span className="sr-only">{focus.taskId || focus.target ? <FocusCrumb /> : <HeaderStatus enabled={enabled} />}</span>
            <HeaderActions threadId={threadId} place={place}>
              <EmberMore threadId={threadId} className={TOGGLE} remember={remember} clearRemember={() => { setRemember(null); }} />
              <FollowUpClock threadId={threadId} />
            </HeaderActions>
          </PaneHeader>
          }>
          {enabled && active && <EmberRecap threadId={threadId} />}
          {enabled && <BoardReplyLanding threadId={threadId} />}
          {welcome && resetId && <EmberArchiveLink resetId={resetId} welcome />}
          <div className={cn("grid min-h-0 min-w-0 flex-1 grid-cols-1 grid-rows-[minmax(0,1fr)]",
            focus.taskId && "grid-rows-[minmax(0,32%)_minmax(0,1fr)] @max-[760px]/ember:has-[[data-ember-feedback]]:grid-rows-[minmax(0,60%)_minmax(0,1fr)] @min-[760px]/ember:grid-cols-[1fr_min(45%,44rem)] @min-[760px]/ember:grid-rows-[minmax(0,1fr)]")}>
            {focus.taskId && <EmberPreview key={focus.taskId} taskId={focus.taskId} />}
            {/* Clipped, as ThreadBody's: in a pane narrower than a thread's minimum the composer's footer stacks and the dock would cover the header. */}
            <div
              className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden"
              ref={bodyRef}
              data-testid="ember-pane-body"
              data-ask-strip={askStrip || undefined}
              style={findOpen ? ({ "--ti-find": "var(--ti-find-open)" } as CSSProperties) : undefined}
            >
              {/* A page Ember showed expands over this body only (InlineHtml PaneOverlay). */}
              <PaneOverlay key={threadId} scope={threadId} threadId={threadId}>
                {loaded && catchingUp && (
                  <div
                    className="pointer-events-none absolute top-[calc(0.5rem+var(--ti-find))] right-4 z-10 flex items-center gap-1.5 rounded-md border bg-cf-surface-overlay/90 px-2 py-0.5 text-caption-sm"
                    data-testid="thread-catching-up"
                  >
                    <Loader2 className="size-3 animate-spin" />
                    catching up…
                  </div>
                )}
                {!loaded && <p className="absolute inset-x-0 top-10 text-center text-body text-cf-text-muted">{watchError ? `Cannot load the conversation: ${watchError}` : "Loading the conversation…"}</p>}
                <EmberPathPlace>
                  <EmberTimeline
                    key={threadId}
                    threadId={threadId}
                    working={timelineWorking}
                    strips={timelineStrips}
                    bottomInset={dockHeight}
                    bridge={bridge}
                  />
                </EmberPathPlace>
                <div className="dock" ref={dockRef}>
                  {/* The pill row (docs/notes/composer-row-pill.md): its Waiting segment covers Ember's background subagents, so no agents strip. */}
                  <ComposerRow key={`row:${threadId}`} threadId={threadId} working={working} bridge={bridge} />
                  {/* A worker's question is answered here; Ember's own question takes the composer instead. */}
                  {enabled && !welcome && open.length === 0 && <EmberAsk threadId={threadId} />}
                  {welcome && <EmberWelcome state={flame} reset={!!resetId} />}
                  {/* Only with nothing to ask: then Ember stays in the header with its "!". A press on it leaves the keyboard in the editor. */}
                  {enabled && loaded && !welcome && open.length === 0 && flame !== "attention" && (
                    <div className="cf-ember-lookout" onMouseDown={(e) => { e.preventDefault(); }}>
                      <EmberPlace key={lookout} id={lookout} name="composer" size="composer" state={flame} />
                    </div>
                  )}
                  {enabled ? (
                    <ThreadComposer
                      key={focus.draftKey}
                      threadId={threadId}
                      emberFocus={focus.target}
                      editorRef={focus.editor}
                      scopeBar={<FocusBar />}
                      focusUnavailable={focus.stale}
                      onEscape={escape}
                      pending={open}
                      busy={busy}
                      askStrip={askStrip && shellPane ? shellPane.paneId : null}
                      placeholder={prompt || PLACEHOLDER}
                      busyPlaceholder={prompt || BUSY_PLACEHOLDER}
                      onEdit={onEdit}
                      onSent={onSent}
                    />
                  ) : (
                    <EmberOff />
                  )}
                </div>
                {/* Beside the list's scroller, not in it, as a thread's (docs/notes/thread-info-own-scroll.md). */}
                <FindBar threadId={threadId} />
                {/* Ember's reply can be quoted into the composer, as a thread's answer can (docs/notes/citations.md). */}
                <CiteLayer key={`cite:${focus.draftKey}`} emberFocus={focus.target} threadId={threadId} paneRef={bodyRef} />
                {/* The find bar searches the chat as it does a thread, opening the turn a match is folded in. */}
                <FindLayer key={`find:${threadId}`} threadId={threadId} paneRef={bodyRef} />
              </PaneOverlay>
            </div>
          </div>
          </EmberAgendaHost>
        </section>
      </EmberFocusContext.Provider>
    </ThreadContext.Provider>
  );
}
