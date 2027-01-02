import { useEffect, useMemo, useRef, type KeyboardEvent } from "react";
import { chordFromEvent } from "@/keys/chord";
import { keyTarget } from "@/lib/keyTarget";
import { ErrorBoundary } from "@/components/error/ErrorBoundary";
import { PaneError } from "@/components/error/fallbacks";
import { noteOutsideRequest } from "@/lib/focusMoves";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { heldByModal } from "@/lib/modalFocus";
import { cn } from "@/lib/utils";
import { focusPaneNow } from "@/shell/commands";
import type { PaneRect } from "@/shell/geometry/types";
import { usePaneDragged } from "@/shell/drag/state";
import { ShellPaneContext, type ShellPane } from "@/shell/paneContext";
import { useRetainedPages } from "@/shell/pageCache";
import { focusPaneBody } from "@/shell/paneBox";
import { askPageKeyboard } from "@/shell/pageKeyboard";
import { shellSurfaceOf } from "@/shell/surfaces/registry";
import { useLayoutStore, usePane, useTab, type TabEntry } from "@/stores/layout";
import { outsideMarkOf, takeFocusRequest, useShellViewStore } from "@/stores/shellView";
import { floatingThreadOf, useFloatingTarget, useFullscreenPane } from "@/shell/fullscreen";
import { useUiStore } from "@/stores/ui";
import { shellBodyDomId, shellTabDomId } from "@/shell/domIds";
import { LinkedRow } from "./LinkedRow";
import { PaneTabStrip } from "./PaneTabStrip";
import { ThreadPaneHeader } from "./ThreadPaneHeader";
import { useHeadedTab } from "@/shell/threadsOpenAs";
import { PaneRail } from "./PaneRail";
import { FloatingComposer } from "./FloatingComposer";

// Keep rendering inside the per-tab error boundary.
function SurfaceBody({ tab }: { tab: TabEntry }) {
  return <>{shellSurfaceOf(tab.kind).render(tab)}</>;
}

function PaneTabBody({ tabId, pane, background }: { tabId: string; pane: ShellPane; background: boolean }) {
  const tab = useTab(tabId);
  const ctx = useMemo(() => background ? { ...pane, tabId, focused: false, background: true } : { ...pane, tabId }, [pane, tabId, background]);
  if (!tab || tab.paneId !== pane.paneId) return null;
  return (
    <ShellPaneContext.Provider value={ctx}>
      <div className={background ? "hidden" : "contents"} inert={background} hidden={background}>
        <ErrorBoundary label={`${tab.kind} tab`} fallback={PaneError}>
          <SurfaceBody tab={tab} />
        </ErrorBoundary>
      </div>
    </ShellPaneContext.Provider>
  );
}

/**
 * Moves the keyboard into a pane's active tab: a thread's prompt (ui promptFocusSeq, which only
 * the focused pane's thread serves: shell/paneContext.ts), the composer's prompt, else the page's
 * focus root, else the body itself.
 */
function focusInto(body: HTMLElement, kind: string, outside: number | undefined): void {
  if (kind === "thread") {
    useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
    // The prompt, which may mount later, takes it only while the user has pressed nothing since.
    if (outside !== undefined) noteOutsideRequest(outside);
    return;
  }
  if (kind === "compose") {
    useUiStore.getState().focusComposer();
    return;
  }
  focusPaneBody(body);
}

function isEditable(el: Element | null): boolean {
  return el instanceof HTMLElement && (el.isContentEditable || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement);
}

/**
 * A key pressed inside the pane, outside text fields, that the window's keymap left alone: its
 * active tab's surface may take it (SurfaceSpec.onKey: a pull request's cmd+shift+c), as the side
 * panel offered its keys. Portalled popups' keys bubble here through React too.
 */
function surfaceKey(e: KeyboardEvent<HTMLElement>, tab: TabEntry | undefined): void {
  if (!tab || e.defaultPrevented) return;
  const onKey = shellSurfaceOf(tab.kind).onKey;
  const chord = onKey ? chordFromEvent(e.nativeEvent) : null;
  if (!onKey || !chord || isEditable(keyTarget(e.nativeEvent))) return;
  if (!onKey(chord, tab)) return;
  e.preventDefault();
  e.stopPropagation();
}

// Keep the keyed body in place across rail, space and full screen changes.
// A parked pane contains only previously mounted, opted-in documents.
export function PaneView({ paneId, rect, focused }: { paneId: string; rect: PaneRect | undefined; focused: boolean }) {
  const parked = !rect || rect.rail;
  const retained = useRetainedPages(paneId, parked);
  return (
    <>
      {rect?.rail && <PaneRail paneId={paneId} rect={rect} focused={focused} />}
      {(!parked || retained.length > 0) && <OpenPane paneId={paneId} rect={parked ? undefined : rect} focused={!parked && focused} retained={retained} />}
    </>
  );
}

/**
 * An open pane: its tab strip (a thread pane's header row under Threads open as Panes or
 * Single: ThreadPaneHeader), then its active tab and any retained documents. A pointer press or the keyboard (Tab)
 * entering it focuses it (pane.focus, shown at once); a focus request (a direction key, a closed
 * tab, a click on a rail's icon) moves the keyboard into its active tab. A key inside it may be
 * its active surface's own (surfaceKey). Full screen, a linked tab's thread composer floats over
 * the body (FloatingComposer), writing to its target (a child's lead unless the child is open).
 */
function OpenPane({ paneId, rect, focused, retained }: { paneId: string; rect: PaneRect | undefined; focused: boolean; retained: string[] }) {
  const pane = usePane(paneId);
  const tab = useTab(rect ? pane?.active ?? "" : "");
  const ids = retained.filter(id => id !== tab?.id && pane?.tabIds.includes(id));
  if (tab) ids.unshift(tab.id);
  const bodyRef = useRef<HTMLDivElement>(null);
  const request = useShellViewStore((s) => (s.focusRequest.paneId === paneId ? s.focusRequest.seq : 0));
  const kind = tab?.kind ?? "";
  const dragged = usePaneDragged(paneId);
  const full = useFullscreenPane() === paneId;
  // A child's surface writes to its lead unless the child (or a thread between) is open in the space.
  const floating = useFloatingTarget(full ? floatingThreadOf(tab) : "");
  useEffect(() => {
    if (!rect || !bodyRef.current || !takeFocusRequest(request, "open")) return;
    // A dialog that opened after the request (the update dialog over a launch) keeps the keyboard.
    if (heldByModal(document.activeElement, bodyRef.current)) return;
    const outside = outsideMarkOf(request);
    focusInto(bodyRef.current, kind, outside);
    // A plugin's page in the tab takes it from there, once it is drawn (shell/pageKeyboard.ts).
    if (tab) askPageKeyboard(tab.id, outside);
    // Only a new request moves the keyboard, once; a tab switching under it or a remount does not.
    // oxlint-disable-next-line react/exhaustive-deps
  }, [request]);
  // Under Threads open as Panes or Single, a pane of one thread (or composer) draws one header row for it, not a strip and the thread's header.
  const headed = useHeadedTab(paneId) !== "";
  const ctx = useMemo<ShellPane>(() => ({ paneId, focused, headed }), [paneId, focused, headed]);
  const takeFocus = () => {
    // Read now: a press right after a key may beat the render.
    const s = useLayoutStore.getState();
    const space = s.spaces[s.panes[paneId]?.spaceId ?? ""];
    if (space?.focus !== paneId) void focusPaneNow(paneId);
  };
  return (
    <section
      className={cn(
        "absolute flex flex-col overflow-hidden rounded-pane border bg-cf-surface shadow-xs",
        // The focused pane's border takes a tint of the accent.
        focused ? "border-cf-accent/60" : "border-cf-divider",
        dragged && "opacity-60",
      )}
      style={rect ? { left: rect.x, top: rect.y, width: rect.w, height: rect.h } : { display: "none" }}
      hidden={!rect}
      inert={!rect}
      aria-label={tab ? undefined : "Pane"}
      aria-labelledby={tab ? shellTabDomId(tab.id) : undefined}
      data-testid={rect && "shell-pane"}
      data-pane-id={rect && paneId}
      data-focused={focused || undefined}
      data-fullscreen={full || undefined}
      data-dragging={dragged || undefined}
      onPointerDownCapture={takeFocus}
      onKeyDown={(e) => {
        surfaceKey(e, tab);
      }}
      // The keyboard entering the pane (Tab) focuses it; a surface focusing itself as it mounts does not.
      onFocusCapture={() => {
        if (lastInputWasKeyboard()) takeFocus();
      }}
    >
      {rect && (headed && tab ? <ThreadPaneHeader tabId={tab.id} focused={focused} fullscreen={full} /> : <PaneTabStrip paneId={paneId} focused={focused} fullscreen={full} />)}
      {tab && <LinkedRow tab={tab} />}
      <div ref={bodyRef} id={rect && shellBodyDomId(paneId)} role="tabpanel" className="relative flex min-h-0 min-w-0 flex-1 flex-col outline-none" data-testid={rect && "shell-pane-body"}>
        {ids.map(id => (
          <PaneTabBody key={id} tabId={id} pane={ctx} background={id !== tab?.id} />
        ))}
      </div>
      {floating && <FloatingComposer key={floating} threadId={floating} paneId={paneId} />}
    </section>
  );
}
