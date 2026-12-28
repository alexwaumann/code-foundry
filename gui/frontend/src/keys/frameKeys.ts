/**
 * The app's chords pressed in a page frame. Keys in a frame never reach the app's document, so
 * the script the daemon writes into every page (internal/preview/frame.js) posts a chord with
 * cmd or ctrl, and an Escape the page left alone, as `{ type: "cf:chord", key, code, meta, ctrl,
 * alt, shift }`. The page shares its realm with that script and can post the same message itself,
 * so a chord is taken as forged unless the host vouches for it: HtmlFrame hears it only from its
 * own frame while the user is in it, and replays only what frameChordAllowed says, which is
 * decided here by the command the chord runs, never by the chord: a rebinding moves the allowance
 * with its command, and a command the user bound to an allowed chord is refused.
 *
 * A page in a view of its own (NativePage) can be vouched for: the host saw the same key go down
 * in that view a moment before, from the keyboard, and matched it to this message once
 * (pageHost.js vouched, pageview_darwin.m tellShell). Such a chord runs what it runs in the
 * shell, as the user pressed it, except a command that answers for the user (answersForUser): in
 * the shell such a chord means what the user is looking at, and from a page it would mean what
 * the page put in front of them.
 */
import { callOf } from "@/api/command";
import { useCommandsStore } from "@/stores/commands";
import { chordFromEvent, normalizeChord } from "./chord";
import { commandBindings, isViewActionChord } from "./bindings";
import { ownChordTaken } from "./ownChords";
import { pageKeyMayStart } from "./pageKeys";

/** The longest key or code a chord message may carry (frame.js MAX_KEY). */
const MAX_KEY = 32;

/**
 * A chord message from a frame's script: the init of the key-down it stands for, or null for
 * any other message.
 */
export function frameChordOf(data: unknown): KeyboardEventInit | null {
  if (typeof data !== "object" || data === null) return null;
  const m = data as Record<string, unknown>;
  if (m.type !== "cf:chord") return null;
  const { key, code, meta, ctrl, alt, shift } = m;
  if (typeof key !== "string" || typeof code !== "string" || key === "" || key.length > MAX_KEY || code.length > MAX_KEY) return null;
  if (typeof meta !== "boolean" || typeof ctrl !== "boolean" || typeof alt !== "boolean" || typeof shift !== "boolean") return null;
  return { key, code, metaKey: meta, ctrlKey: ctrl, altKey: alt, shiftKey: shift };
}

/**
 * The view actions (keys/bindings.ts viewActions) a frame may run: the palette (empty), the
 * sidebar, the thread jumps and the space switches. Not the zoom chords, which save a setting.
 */
const FRAME_VIEW_CHORDS: ReadonlySet<string> = new Set(
  ["cmd+k", "cmd+b", ...Array.from({ length: 9 }, (_, i) => `cmd+${String(i + 1)}`), ...Array.from({ length: 9 }, (_, i) => `cmd+ctrl+${String(i + 1)}`)].map((c) => normalizeChord(c) ?? c),
);

/**
 * Whether the app replays `chord` from a page frame: a frame in pane `paneId` (null: one in no
 * pane, the lightbox or a popup, which gets Escape only). `vouched`: the host saw the chord
 * pressed in the page's view (above), and it may run what it runs in the shell. The chord is
 * looked up as handleKeyDown will look it up in the same moment. Should the keymap look it up
 * again later, the command it finds then is held to the same rule (keys/pageKeys.ts).
 */
export function frameChordAllowed(chord: string, paneId: string | null, vouched = false): boolean {
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  if (chord === "escape") return c === undefined || pageKeyMayStart(c, chord, { paneId, vouched });
  if (paneId === null) return false;
  // A view action wins over any command bound to its chord: only the listed ones (not zoom).
  if (isViewActionChord(chord)) return vouched || FRAME_VIEW_CHORDS.has(chord);
  // A chord that runs no command still does in the shell what a listener of its own does there (⌘L).
  if (c === undefined) return vouched;
  return pageKeyMayStart(c, chord, { paneId, vouched });
}

/** The chord that a key-down's init stands for. */
function chordOf(init: KeyboardEventInit): string | null {
  return chordFromEvent({ key: init.key ?? "", code: init.code ?? "", metaKey: !!init.metaKey, ctrlKey: !!init.ctrlKey, altKey: !!init.altKey, shiftKey: !!init.shiftKey });
}

/**
 * Whether a chord from a page in pane `paneId` runs something in the app when it is replayed: a
 * view action or a command that frameChordAllowed lets it start, or what a listener of the shell's
 * own takes (keys/ownChords.ts). A chord the app has nothing for runs nothing. Not Escape, which a
 * page's full screen takes first.
 */
export function frameChordRuns(init: KeyboardEventInit, paneId: string | null, vouched: boolean): boolean {
  const chord = chordOf(init);
  if (chord === null || chord === "escape" || !frameChordAllowed(chord, paneId, vouched)) return false;
  return isViewActionChord(chord) || commandBindings(useCommandsStore.getState().commands).has(chord) || ownChordTaken(chord);
}

/**
 * Whether a chord from a page is the one Save File (file.write) is bound to, which a page that
 * saves for itself (cfView.onSave) takes. A view action's chord wins over it, as everywhere.
 */
export function frameSaveChord(init: KeyboardEventInit): boolean {
  const chord = chordOf(init);
  if (chord === null || isViewActionChord(chord)) return false;
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c !== undefined && callOf(c) === "file.write";
}
