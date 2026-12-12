import { chordFromEvent } from "@/keys/chord";
import { frameChordAllowed } from "@/keys/frameKeys";
import { focusPaneNow } from "@/shell/commands";
import { useLayoutStore } from "@/stores/layout";

export const CHORD_GAP_MS = 150;

// File frames and plugin documents share the same command allowlist. The
// caller checks the source and user presence before forwarding a chord.
export function forwardFrameChord(chord: KeyboardEventInit, paneId: string | null, last: { current: number }, replay: (chord: KeyboardEventInit) => void, escape?: (key: "Escape") => void) {
  const now = performance.now();
  const name = chordFromEvent({ key: chord.key ?? "", code: chord.code ?? "", metaKey: chord.metaKey ?? false, ctrlKey: chord.ctrlKey ?? false, altKey: chord.altKey ?? false, shiftKey: chord.shiftKey ?? false });
  if (!name || now - last.current < CHORD_GAP_MS) return;
  if (name === "escape" && escape) {
    last.current = now;
    escape("Escape");
    return;
  }
  if (!frameChordAllowed(name, paneId)) return;
  last.current = now;
  focusOwnPane(paneId);
  replay(chord);
}

/**
 * The frame's pane takes the focus, as a press in the pane does (PaneView takeFocus): the
 * keyboard went into its page. Nothing for a frame in no pane.
 */
export function focusOwnPane(paneId: string | null): void {
  if (paneId === null) return;
  const s = useLayoutStore.getState();
  const space = s.spaces[s.panes[paneId]?.spaceId ?? ""];
  if (space && space.focus !== paneId) void focusPaneNow(paneId);
}

/**
 * A key pressed in the frame's page, as a key-down on the iframe element: the app's key
 * handling (keys/bindings.ts handleKeyDown, Shell's Escape out of full screen) takes it as a
 * key pressed there. Only what frameChordAllowed let through comes here.
 */
export function replayKey(frame: HTMLElement | null, init: KeyboardEventInit): void {
  frame?.dispatchEvent(new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true }));
}
