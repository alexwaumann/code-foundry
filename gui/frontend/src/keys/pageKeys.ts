/**
 * A key pressed in a page, as the shell replays it (components/page/frameInput.ts replayKey,
 * NativePage's runKey): a key-down the shell makes itself in its own document, once
 * keys/frameKeys.ts frameChordAllowed has let the chord through. The shell marks that key-down
 * with where it came from, in a map only the shell holds, and the keymap (keys/bindings.ts) holds
 * the command it starts from it to the same rule, for that command. The keymap may look the
 * chord up again later, as it does on a list for an older context (startWhenListed), and another
 * command may have the chord by then.
 */
import { NEXT_BACK, NEXT_DONE, NEXT_WAITING, SEARCH_TEXT } from "@/api/rowCalls";
import { callOf, type CommandView } from "@/api/command";
import { useLayoutStore } from "@/stores/layout";

/** Where a key from a page came from. */
export interface PageKeyOrigin {
  /** The pane of the page's frame; null: a frame in no pane (the lightbox, a popup). */
  paneId: string | null;
  /** The window saw the key pressed in the page's view (keys/frameKeys.ts). */
  vouched: boolean;
}

const origins = new WeakMap<Event, PageKeyOrigin>();

/** The key-down that stands for `init` pressed in a page, marked with where it came from. */
export function pageKeyEvent(init: KeyboardEventInit, origin: PageKeyOrigin): KeyboardEvent {
  const e = new KeyboardEvent("keydown", { ...init, bubbles: true, cancelable: true });
  origins.set(e, { paneId: origin.paneId, vouched: origin.vouched });
  return e;
}

/** Where a key-down came from when the shell replayed it from a page; undefined for any other. */
export function pageKeyOf(e: Event): PageKeyOrigin | undefined {
  return origins.get(e);
}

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

/**
 * Whether `chord`, pressed in a page (`origin`), may start the command `c`. Never a command that
 * answers for the user (answersForUser): in the shell such a chord is about what the user is
 * looking at, and from a page it would be about what the page put in front of them. Any other
 * when the window saw the chord pressed in the page's view; else only the listed ones. Escape
 * also backs out of a subagent's view, from a frame in no pane too.
 */
export function pageKeyMayStart(c: CommandView, chord: string, origin: PageKeyOrigin): boolean {
  const name = callOf(c);
  if (chord === "escape" && ESCAPE_COMMANDS.has(name)) return true;
  if (origin.paneId === null || c.answersForUser) return false;
  if (origin.vouched) return true;
  if (name === "tab.close") return tabCloseAllowed(origin.paneId);
  return FRAME_COMMANDS.has(name) || name.startsWith("pane.focus ");
}
