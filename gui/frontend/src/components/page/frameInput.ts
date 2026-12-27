import { chordFromEvent } from "@/keys/chord";
import { frameChordAllowed } from "@/keys/frameKeys";
import { pageKeyEvent, type PageKeyOrigin } from "@/keys/pageKeys";
import { focusPaneNow } from "@/shell/commands";
import { useLayoutStore } from "@/stores/layout";

export const CHORD_GAP_MS = 150;

/**
 * File frames and plugin documents share the same command allowlist. The caller checks the
 * source and user presence before forwarding a chord. `vouched`: the host saw this chord pressed
 * in the page's view (keys/frameKeys.ts), so it is no burst a page made up, and the same chord
 * twice quickly runs twice, as in the shell. `replay` gets where the chord came from, which the
 * key-down it makes carries (keys/pageKeys.ts).
 */
export function forwardFrameChord(chord: KeyboardEventInit, paneId: string | null, last: { current: number }, replay: (chord: KeyboardEventInit, origin: PageKeyOrigin) => void, { escape, vouched = false }: { escape?: (key: "Escape") => void; vouched?: boolean } = {}) {
  const now = performance.now();
  const name = chordFromEvent({ key: chord.key ?? "", code: chord.code ?? "", metaKey: chord.metaKey ?? false, ctrlKey: chord.ctrlKey ?? false, altKey: chord.altKey ?? false, shiftKey: chord.shiftKey ?? false });
  if (!name || (!vouched && now - last.current < CHORD_GAP_MS)) return;
  if (name === "escape" && escape) {
    last.current = now;
    escape("Escape");
    return;
  }
  if (!frameChordAllowed(name, paneId, vouched)) return;
  last.current = now;
  focusOwnPane(paneId);
  replay(chord, { paneId, vouched });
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
 * A key pressed in a frame in the app's own document, as a key-down on the iframe element: the
 * app's key handling (keys/bindings.ts handleKeyDown, Shell's Escape out of full screen) takes it
 * as a key pressed there, marked with where it came from (`origin`). Only what frameChordAllowed
 * let through comes here. A page in a view of its own has PageHandle.runKey.
 */
export function replayKey(frame: HTMLElement | null, init: KeyboardEventInit, origin: PageKeyOrigin): void {
  frame?.dispatchEvent(pageKeyEvent(init, origin));
}
