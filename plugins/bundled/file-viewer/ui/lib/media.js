/** The player's words, numbers and state, apart from the element so that they are tested alone. */
/** "0:07", "4:32", "1:02:03"; "--:--" for a time not known (a stream of no set length, NaN before metadata). */
export function formatTime(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0)
        return "--:--";
    const total = Math.floor(seconds);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}
/** The speed menu's choices, slowest first. */
export const RATES = [0.5, 1, 1.25, 1.5, 2];
/** "0.5×", "1×", "1.25×". */
export const rateLabel = (rate) => `${rate}×`;
export const PLAYBACK = { volume: 1, muted: false, rate: 1 };
/** How much Up and Down change the volume. */
export const VOLUME_STEP = 0.1;
const clampVolume = (v) => Math.min(1, Math.max(0, Math.round(v * 100) / 100));
/** What was saved, with anything another version left that does not fit put back. */
export function playbackOf(saved) {
    const p = (saved && typeof saved === "object" ? saved : {});
    return {
        volume: typeof p.volume === "number" && Number.isFinite(p.volume) ? clampVolume(p.volume) : PLAYBACK.volume,
        muted: typeof p.muted === "boolean" ? p.muted : PLAYBACK.muted,
        rate: RATES.find((r) => r === p.rate) ?? PLAYBACK.rate,
    };
}
/** Raising the volume above 0 unmutes, as a player's slider does; 0 leaves mute alone. */
export function withVolume(p, volume) {
    const v = clampVolume(volume);
    return { ...p, volume: v, muted: v > 0 ? false : p.muted };
}
/** The speaker: mute, or unmute; unmuting at volume 0 brings it back to half, so that it is heard. */
export function toggledMute(p) {
    return p.muted || p.volume === 0 ? { ...p, muted: false, volume: p.volume === 0 ? 0.5 : p.volume } : { ...p, muted: true };
}
/** What the header says of the file beside its size: "0:42 · 1440 × 900". */
export function mediaDetails(facts) {
    const parts = [];
    if (Number.isFinite(facts.duration))
        parts.push(formatTime(facts.duration));
    if (facts.width > 0 && facts.height > 0)
        parts.push(`${facts.width} × ${facts.height}`);
    return parts.join(" · ");
}
export function rangesOf(r) {
    return Array.from({ length: r.length }, (_, i) => ({ start: r.start(i), end: r.end(i) }));
}
/**
 * Where the buffered stretch the playhead is in ends: what plays without waiting. Ranges ahead
 * of it (a seek's) do not count, and it is `time` itself when nothing at the playhead is
 * buffered. A small gap before the playhead (the element's rounding) still counts as in.
 */
export function bufferedEnd(ranges, time) {
    const slack = 0.25;
    const hit = ranges.find((r) => r.start - slack <= time && time <= r.end + slack);
    return hit ? Math.max(hit.end, time) : time;
}
export const initialPlayer = { status: "loading", fresh: true, playing: false, time: 0, buffered: 0, facts: null, scrub: null };
export function player(s, e) {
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
export function errorOutcome(fresh, code) {
    if (code === 1)
        return "ignore";
    if (!fresh)
        return "again";
    return code === 2 ? "failed" : "unplayable";
}
/** How far Left and Right seek, in seconds. */
export const SEEK_STEP = 5;
const KEYS = {
    " ": "toggle", ArrowLeft: "back", ArrowRight: "forward", ArrowUp: "louder", ArrowDown: "quieter",
    m: "mute", M: "mute", f: "fullscreen", F: "fullscreen",
};
/**
 * The action a key in the player asks for, or null to leave it: anything with a modifier (the
 * app's chords), a key something inside already took (a slider's Home and End), typing in a
 * field, a menu's own keys, and Space on a button (it presses the button). F only where full
 * screen is offered.
 */
export function playerKeyAction(e, canFullscreen) {
    if (e.defaultPrevented || e.isComposing === true || e.metaKey || e.ctrlKey || e.altKey || e.shiftKey)
        return null;
    const action = KEYS[e.key];
    if (action === undefined)
        return null;
    const t = typeof e.target?.closest === "function" ? e.target : null;
    if (t?.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"], [role="menu"], [role="menuitemradio"], [role="menuitem"]'))
        return null;
    if (e.key === " " && t?.closest("button"))
        return null;
    if (action === "fullscreen" && !canFullscreen)
        return null;
    return action;
}
