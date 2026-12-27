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
import { NEXT_BACK, NEXT_DONE, NEXT_WAITING, SEARCH_TEXT } from "@/api/rowCalls";
import { callOf, type CommandView } from "@/api/command";
import { useCommandsStore } from "@/stores/commands";
import { useLayoutStore } from "@/stores/layout";
import { chordFromEvent, normalizeChord } from "./chord";
import { commandBindings, isViewActionChord } from "./bindings";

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
 * The commands a frame's chord may run, besides pane.focus <direction>: each only changes what
 * the window shows (which page, sheet, thread, tab or pane is in front), takes no argument the
 * page could choose, and moves nothing the daemon keeps but the layout. tab.close only under
 * tabCloseAllowed. thread.new opens the project picker, and only the user's own send in the
 * composer makes a thread. tab.reopen brings back what the user closed; a terminal's tab comes
 * back as a fresh shell where the closed one started, which runs nothing the page chose.
 */
export const FRAME_COMMANDS: ReadonlySet<string> = new Set([
  "view.back",
  "view.forward",
  "settings.open",
  "help.open",
  "help.open shortcuts",
  "usage.open",
  "thread.info",
  SEARCH_TEXT,
  "thread.goto",
  "pr.goto",
  "file.goto",
  "file.goto --text",
  "thread.next",
  NEXT_BACK,
  NEXT_WAITING,
  NEXT_DONE,
  "tab.focus next",
  "tab.focus previous",
  "pane.fullscreen",
  "tab.close",
  "tab.reopen",
  "thread.diff",
  "thread.new",
]);

/** What Escape may run besides nothing: back out of a subagent's view. */
const ESCAPE_COMMANDS: ReadonlySet<string> = new Set(["thread.agent.up"]);

/**
 * tab.close from the frame in pane `paneId`: that pane is in the current space and has the focus,
 * and its tab is not a terminal's. The tab closed is the one in front in the page's own pane (a
 * page behind is hidden and never present, and a card in a thread is in that thread's tab).
 * Closing it asks about unsaved text as it does for the user, and a closed tab opens again. A
 * terminal's would end what runs in it.
 */
function tabCloseAllowed(paneId: string): boolean {
  const s = useLayoutStore.getState();
  const pane = s.panes[paneId];
  if (!pane || pane.spaceId !== s.currentSpaceId || s.spaces[pane.spaceId]?.focus !== paneId) return false;
  const tab = s.tabs[pane.active];
  return tab !== undefined && tab.kind !== "terminal";
}

function commandAllowed(c: CommandView, paneId: string, vouched: boolean): boolean {
  if (c.answersForUser) return false;
  const name = callOf(c);
  if (vouched) return true;
  if (name === "tab.close") return tabCloseAllowed(paneId);
  return FRAME_COMMANDS.has(name) || name.startsWith("pane.focus ");
}

/**
 * Whether the app replays `chord` from a page frame: a frame in pane `paneId` (null: one in no
 * pane, the lightbox or a popup, which gets Escape only). `vouched`: the host saw the chord
 * pressed in the page's view (above), and it may run what it runs in the shell. The chord is
 * looked up as handleKeyDown will look it up in the same moment, so what is allowed here is what
 * runs.
 */
export function frameChordAllowed(chord: string, paneId: string | null, vouched = false): boolean {
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  if (chord === "escape") return c === undefined || ESCAPE_COMMANDS.has(callOf(c)) || (paneId !== null && commandAllowed(c, paneId, vouched));
  if (paneId === null) return false;
  // A view action wins over any command bound to its chord: only the listed ones (not zoom).
  if (isViewActionChord(chord)) return vouched || FRAME_VIEW_CHORDS.has(chord);
  // A chord that runs no command still does in the shell what a listener of its own does there (⌘L).
  if (c === undefined) return vouched;
  return commandAllowed(c, paneId, vouched);
}

/**
 * Whether a chord from a page is the one Save File (file.write) is bound to, which a page that
 * saves for itself (cfView.onSave) takes. A view action's chord wins over it, as everywhere.
 */
export function frameSaveChord(init: KeyboardEventInit): boolean {
  const chord = chordFromEvent({ key: init.key ?? "", code: init.code ?? "", metaKey: !!init.metaKey, ctrlKey: !!init.ctrlKey, altKey: !!init.altKey, shiftKey: !!init.shiftKey });
  if (chord === null || isViewActionChord(chord)) return false;
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c !== undefined && callOf(c) === "file.write";
}
