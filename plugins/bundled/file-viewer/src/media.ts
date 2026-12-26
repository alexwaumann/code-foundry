/** The player's words, numbers and state, apart from the element so that they are tested alone. */

/** "0:07", "4:32", "1:02:03"; "--:--" for a time not known (a stream of no set length, NaN before metadata). */
export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "--:--";
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

/** The speed menu's choices, slowest first. */
export const RATES = [0.5, 1, 1.25, 1.5, 2] as const;

/** "0.5×", "1×", "1.25×". */
export const rateLabel = (rate: number) => `${rate}×`;

/** Volume, mute and speed: one choice for every file and every tab, so the next file plays as the last one did. */
export interface Playback {
  /** 0 to 1, as the element's volume. */
  volume: number;
  muted: boolean;
  rate: number;
}

export const PLAYBACK: Playback = { volume: 1, muted: false, rate: 1 };

/** How much Up and Down change the volume. */
export const VOLUME_STEP = 0.1;

const clampVolume = (v: number) => Math.min(1, Math.max(0, Math.round(v * 100) / 100));

/** What was saved, with anything another version left that does not fit put back. */
export function playbackOf(saved: unknown): Playback {
  const p = (saved && typeof saved === "object" ? saved : {}) as Partial<Record<keyof Playback, unknown>>;
  return {
    volume: typeof p.volume === "number" && Number.isFinite(p.volume) ? clampVolume(p.volume) : PLAYBACK.volume,
    muted: typeof p.muted === "boolean" ? p.muted : PLAYBACK.muted,
    rate: RATES.find((r) => r === p.rate) ?? PLAYBACK.rate,
  };
}

/** Raising the volume above 0 unmutes, as a player's slider does; 0 leaves mute alone. */
export function withVolume(p: Playback, volume: number): Playback {
  const v = clampVolume(volume);
  return { ...p, volume: v, muted: v > 0 ? false : p.muted };
}

/** The speaker: mute, or unmute; unmuting at volume 0 brings it back to half, so that it is heard. */
export function toggledMute(p: Playback): Playback {
  return p.muted || p.volume === 0 ? { ...p, muted: false, volume: p.volume === 0 ? 0.5 : p.volume } : { ...p, muted: true };
}

/** What the element told once its metadata loaded. */
export interface MediaFacts {
  /** Seconds; NaN or Infinity when it has no set length. */
  duration: number;
  /** The video's frame; 0 for audio. */
  width: number;
  height: number;
}

/** What the header says of the file beside its size: "0:42 · 1440 × 900". */
export function mediaDetails(facts: MediaFacts): string {
  const parts: string[] = [];
  if (Number.isFinite(facts.duration)) parts.push(formatTime(facts.duration));
  if (facts.width > 0 && facts.height > 0) parts.push(`${facts.width} × ${facts.height}`);
  return parts.join(" · ");
}

/** A buffered range, in seconds. */
export interface Range {
  start: number;
  end: number;
}

export function rangesOf(r: TimeRanges): Range[] {
  return Array.from({ length: r.length }, (_, i) => ({ start: r.start(i), end: r.end(i) }));
}

/**
 * Where the buffered stretch the playhead is in ends: what plays without waiting. Ranges ahead
 * of it (a seek's) do not count, and it is `time` itself when nothing at the playhead is
 * buffered. A small gap before the playhead (the element's rounding) still counts as in.
 */
export function bufferedEnd(ranges: readonly Range[], time: number): number {
  const slack = 0.25;
  const hit = ranges.find((r) => r.start - slack <= time && time <= r.end + slack);
  return hit ? Math.max(hit.end, time) : time;
}

export type PlayerStatus = "loading" | "ready" | "unplayable" | "failed";

export interface PlayerState {
  status: PlayerStatus;
  /** The address on the element has not loaded its metadata yet. An error now is the file's
   * (WebKit cannot decode it), not an old address's: one that loaded and then fails is asked
   * for again first. */
  fresh: boolean;
  playing: boolean;
  time: number;
  buffered: number;
  /** From the first metadata; kept across a new address, so that the header does not flicker. */
  facts: MediaFacts | null;
  /** The scrubber's value while it is dragged: the clock moves `time`, never the thumb under the pointer. */
  scrub: number | null;
}

export const initialPlayer: PlayerState = { status: "loading", fresh: true, playing: false, time: 0, buffered: 0, facts: null, scrub: null };

export type PlayerEvent =
  | { type: "source" }
  | { type: "meta"; facts: MediaFacts }
  | { type: "duration"; duration: number }
  | { type: "time"; time: number; ranges: readonly Range[] }
  | { type: "progress"; ranges: readonly Range[] }
  | { type: "play" }
  | { type: "pause" }
  | { type: "ended" }
  | { type: "seek"; time: number }
  | { type: "scrub"; value: number }
  | { type: "scrubEnd" }
  | { type: "unplayable" }
  | { type: "failed" };

export function player(s: PlayerState, e: PlayerEvent): PlayerState {
  switch (e.type) {
    case "source": return { ...s, status: "loading", fresh: true, playing: false, scrub: null };
    case "meta": return { ...s, status: "ready", fresh: false, facts: e.facts };
    case "duration": return s.facts ? { ...s, facts: { ...s.facts, duration: e.duration } } : s;
    case "time": return { ...s, time: e.time, buffered: bufferedEnd(e.ranges, e.time) };
    case "progress": return { ...s, buffered: bufferedEnd(e.ranges, s.time) };
    case "play": return { ...s, playing: true };
    case "pause": return { ...s, playing: false };
    case "ended": return { ...s, playing: false, time: s.facts && Number.isFinite(s.facts.duration) ? s.facts.duration : s.time };
    case "seek": return { ...s, time: e.time };
    case "scrub": return { ...s, scrub: e.value };
    case "scrubEnd": return s.scrub === null ? s : { ...s, time: s.scrub, scrub: null };
    case "unplayable": return { ...s, status: "unplayable", playing: false };
    case "failed": return { ...s, status: "failed", playing: false };
  }
}

/**
 * What the element's error means (MediaError's code):
 *  - "ignore": the load was stopped on purpose (another address replaced it, the player let go).
 *  - "again": an address that loaded fails: Code Foundry restarted, or the connection dropped.
 *    Ask for another and go on where it was.
 *  - "unplayable": a new address fails before its metadata: WebKit cannot play the file.
 *  - "failed": a new address's connection fails.
 */
export function errorOutcome(fresh: boolean, code: number): "ignore" | "again" | "unplayable" | "failed" {
  if (code === 1) return "ignore";
  if (!fresh) return "again";
  return code === 2 ? "failed" : "unplayable";
}

export type PlayerAction = "toggle" | "back" | "forward" | "louder" | "quieter" | "mute" | "fullscreen";

/** How far Left and Right seek, in seconds. */
export const SEEK_STEP = 5;

const KEYS: Readonly<Record<string, PlayerAction>> = {
  " ": "toggle", ArrowLeft: "back", ArrowRight: "forward", ArrowUp: "louder", ArrowDown: "quieter",
  m: "mute", M: "mute", f: "fullscreen", F: "fullscreen",
};

/** The parts of a keydown the player looks at. */
export interface PlayerKey {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  defaultPrevented: boolean;
  isComposing?: boolean;
  target: EventTarget | null;
}

/**
 * The action a key in the player asks for, or null to leave it: anything with a modifier (the
 * app's chords), a key something inside already took (a slider's Home and End), typing in a
 * field, a menu's own keys, and Space on a button (it presses the button). F only where full
 * screen is offered.
 */
export function playerKeyAction(e: PlayerKey, canFullscreen: boolean): PlayerAction | null {
  if (e.defaultPrevented || e.isComposing === true || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return null;
  const action = KEYS[e.key];
  if (action === undefined) return null;
  const t = typeof (e.target as Element | null)?.closest === "function" ? e.target as Element : null;
  if (t?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="menuitemradio"], [role="menuitem"]')) return null;
  if (e.key === " " && t?.closest("button")) return null;
  if (action === "fullscreen" && !canFullscreen) return null;
  return action;
}
