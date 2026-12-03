/**
 * The live worker card's title line, kept in sight at the top of the thread's scroll area
 * (docs/notes/worker-card-under-header.md). The thread pane draws it (WorkerPin.tsx) in a
 * track that runs from the card's title line to the list's end, as `position: sticky`: it
 * sits exactly over the card's own title while the card is in view, and the browser stops
 * it 8px below the top edge (--wpin-top) once the card's title would go above that, so the hand-off has no frame of lag in
 * either direction. What is decided here is only how it looks there: whether it is pinned
 * (the chevron, a button that opens the lines) and how round its bottom corners are.
 */
import type { TimelineRow, WorkersRow } from "./threadTimeline";
import { isLive } from "./workerRuns";

/** The card's corner radius (thread.css .wcard, 10px). */
export const PIN_RADIUS = 10;

/** Whether a card pins: the current one (not frozen) while any of its workers is live. */
export function pinnable(row: TimelineRow): row is WorkersRow {
  return row.type === "workers" && row.live && row.lines.some((l) => isLive(l.state));
}

/** The index of the card that pins in a thread's rows; -1 for none. Only the current card can, and there is at most one. */
export function pinIndex(rows: readonly TimelineRow[]): number {
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    if (r && pinnable(r)) return i;
  }
  return -1;
}

/** Where things are, as tops and bottoms on screen (any one origin, px). */
export interface PinGeometry {
  /** The card's title line's top where the flow has it (the track's top). */
  title: number;
  /** The pinned line's top as drawn: the title's, or where it rests (8px below the top edge) once the title is above that. */
  pin: number;
  /** The pinned line's height, its borders included. */
  height: number;
  /** The card's bottom; null when its row is not mounted (far above: virtualized away). */
  cardBottom: number | null;
}

export interface PinState {
  /** The line is held where it rests (the card's title is above it): it shows its chevron and opens the lines. */
  pinned: boolean;
  /**
   * Its bottom corners' radius: square while the card's lines go on under it (it is the top
   * of that card), round once they have all gone under it (it stands alone), in between as
   * the last line's rounded bottom slides under it, so the outline never jumps.
   */
  radius: number;
}

/** How the line looks for where things are (half a pixel of slack for subpixel layout). */
export function pinState(g: PinGeometry): PinState {
  const pinned = g.pin - g.title >= 0.5;
  const below = g.cardBottom === null ? Number.NEGATIVE_INFINITY : g.cardBottom - (g.pin + g.height);
  return { pinned, radius: Math.min(PIN_RADIUS, Math.max(0, PIN_RADIUS - below)) };
}
