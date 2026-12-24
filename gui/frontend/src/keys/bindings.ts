import { callName, callOf, type CommandView, type UiContextView } from "@/api/command";
import { promptedArgs } from "@/palette/args";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { keyTarget } from "@/lib/keyTarget";
import { statusLine } from "@/lib/statusLine";
import { canNewLike, canRunElsewhere } from "@/lib/threadRow";
import { canMarkUnread } from "@/lib/markUnread";
import { refreshCommands, runCommandForResult, useCommandsStore, whenListed } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { sidebarThreadOrder } from "@/stores/shellList";
import { openAddProject } from "@/stores/addProject";
import { composeLike, openNewThreadPicker } from "@/stores/compose";
import { canMoveThread, openMovePicker } from "@/stores/movePicker";
import { openPublishDialog } from "@/stores/publish";
import { openNewWorkspaceDialog } from "@/stores/workspaceActions";
import { allSurfaces } from "@/stores/plugins";
import { presentPromptHistory } from "@/stores/historyComposers";
import { canSaveFile } from "@/stores/fileEdit";
import { presentFileSave } from "@/stores/fileRequest";
import { presentFileFinder, presentTextFinder } from "@/stores/fileFinder";
import { canSearchFile, fileFindTabAt, handOffFileFind, presentFileFind } from "@/stores/fileFind";
import { canSearchPage, pageFindAt, presentPageFind } from "@/stores/pageFind";
import { presentTerminalFind } from "@/stores/terminalFind";
import { presentThreadFind } from "@/stores/threadFind";
import { presentSearch } from "@/stores/threadSearch";
import { presentGotoThread } from "@/stores/gotoThread";
import { presentGotoPullRequest } from "@/stores/gotoPullRequest";
import { presentDictationToggle } from "@/stores/dictation";
import { cancelSetup } from "@/stores/setupActions";
import { presentSnooze } from "@/stores/snoozeDialog";
import { presentSnoozeDefault } from "@/stores/snoozeDefault";
import { getViewing, leaveSubagent } from "@/stores/subagentView";
import { jumpToNeighbour } from "@/stores/threadNeighbours";
import { toggleThreadInfo, useCardRoom } from "@/stores/threadInfoOverlay";
import { useThreadsStore } from "@/stores/threads";
import { zoomUi } from "@/stores/settings";
import { renameInSidebar, useUiStore } from "@/stores/ui";
import { openUpdateDialog } from "@/stores/update";
import { historyCommand, openThemes, showView, toggleHelp, toggleView } from "@/stores/views";
import { presentShellCommand, SHELL_PRESENTERS } from "@/shell/keyPresenters";
import { presentFullscreen } from "@/shell/fullscreen";
import { layoutAllows } from "@/shell/paletteGates";
import { hasLiveChoices } from "@/palette/liveArgs";
import { useLayoutStore } from "@/stores/layout";
import { switchSpaceAt } from "@/shell/spaceActions";
import { shellDrawn } from "@/stores/shellView";
import { openNextNeedsPopup } from "@/stores/needs";
import { openNextFinished } from "@/stores/finishedNext";
import { dismissUndo, noteFieldEdit, runUndo, UNDO_CHORD, undoFieldEdited, undoShowing } from "@/stores/putAwayUndo";
import { notify } from "@/lib/notify";
import { isSnoozed } from "@/lib/snooze";
import { topModal } from "@/lib/modalFocus";
import { chordFromEvent, isTakenChord, normalizeChord, terminalYieldable } from "./chord";
import { digitsJumpToThreads } from "./jumpHold";

/**
 * GUI-local view actions. They change only what the window shows (palette, sidebar,
 * zoom, which row is selected), never daemon state, so they are not registry commands.
 * Every chord here is "global": it wins even when a terminal has the keyboard.
 */
export interface ViewAction {
  chord: string;
  title: string;
  /** The registry command this chord stands in for, when that command has no keybinding of its own (palette.open: cmd+k opens the palette here), so its button can name the key. */
  command?: string;
  run: () => void;
}

/**
 * Selects the Nth thread in sidebar order: only rows on screen count (not a collapsed section's,
 * but for the open thread's, nor hidden threads); on the collapsed rail, its icons. Holding cmd
 * shows each row's N (keys/jumpHold.ts).
 */
function jumpTo(n: number): void {
  const id = sidebarThreadOrder()[n - 1];
  if (id !== undefined) useUiStore.getState().select({ kind: "thread", id }, { focusPrompt: true });
}

/**
 * thread.needs.next (cmd+shift+n): the popup of the next thread in the Needs you list
 * (stores/needs.ts; nothing visible when none waits). Before the window's first draw (the
 * layout has not arrived) the popup shows once it draws. True when it went somewhere.
 */
export function nextAttention(): boolean {
  return openNextNeedsPopup();
}

export function togglePalette(): void {
  const ui = useUiStore.getState();
  // Closed: the keyboard goes back to what had it, as on Escape.
  if (ui.palette.open) ui.closePalette(true);
  else ui.openPalette();
}

/** A selected thread's prompt takes the keyboard (ThreadComposer). */
function focusThreadPrompt(): void {
  if (useUiStore.getState().selection.kind === "thread") useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
}

/**
 * cmd+b (a GUI view action), and the top bar's sidebar toggle: the full list collapses to the
 * icon rail (the thread's prompt takes the keyboard), the rail opens to the full list (which takes it).
 */
export function toggleSidebar(): void {
  const ui = useUiStore.getState();
  if (ui.sidebarExpanded) {
    ui.toggleSidebar();
    focusThreadPrompt();
  } else {
    ui.focusSidebar();
  }
}

/** Page zoom; saved to appearance.zoom in the settings file. */
function zoom(direction: 1 | -1 | null): void {
  zoomUi(direction);
}

export const viewActions: readonly ViewAction[] = [
  { chord: "cmd+k", title: "Command palette", command: "palette.open", run: togglePalette },
  { chord: "cmd+b", title: "Toggle sidebar", run: toggleSidebar },
  ...Array.from({ length: 9 }, (_, i) => ({
    chord: `cmd+${String(i + 1)}`,
    title: `Jump to thread ${String(i + 1)}`,
    run: () => {
      jumpTo(i + 1);
    },
  })),
  ...Array.from({ length: 9 }, (_, i) => ({
    chord: `cmd+ctrl+${String(i + 1)}`,
    title: `Switch to space ${String(i + 1)}`,
    run: () => {
      if (shellDrawn()) switchSpaceAt(i + 1);
    },
  })),
  { chord: "cmd+=", title: "Zoom in", run: () => { zoom(1); } },
  // cmd++ as typed on the main row: the + key is shift+= (chords match physical keys). The numpad's + is cmd+= already (chord.ts).
  { chord: "cmd+shift+=", title: "Zoom in", run: () => { zoom(1); } },
  { chord: "cmd+-", title: "Zoom out", run: () => { zoom(-1); } },
  { chord: "cmd+0", title: "Reset zoom", run: () => { zoom(null); } },
];

/**
 * A view action's chord, for a tooltip that names it: the one that runs `run`, or (a command's
 * name) the one that stands in for that command; "" when none. Reserved chords
 * (internal/command/chord.go), so no rebind moves them.
 */
export function viewActionChord(of: string | (() => void)): string {
  return viewActions.find((a) => (typeof of === "string" ? a.command === of : a.run === of))?.chord ?? "";
}

const viewActionMap = new Map(viewActions.map((a) => [normalizeChord(a.chord) ?? a.chord, a]));

/** True for a chord a GUI view action owns (a command bound to it never fires). */
export function isViewActionChord(chord: string): boolean {
  return viewActionMap.has(normalizeChord(chord) ?? chord);
}

/** Whether a set has this call: the call itself, or its command, which has all of its rows. */
const has = (set: ReadonlySet<string>, call: string): boolean => set.has(call) || set.has(callName(call));

/**
 * Commands whose GUI presenter supplies the context the daemon needs: thread.new's
 * project picker picks the project. They start (palette, chord, button) even where the
 * daemon lists them as unavailable, e.g. with nothing selected.
 */
const contextSupplied: ReadonlySet<string> = new Set(["thread.new"]);

/**
 * The menu and key map share the window presenter even outside the daemon context.
 * cmd+t's terminal.new opens a free terminal in the home directory where no thread is in
 * context (shell/terminalActions.ts newTerminalTab). The palette and buttons still follow
 * the daemon: there the free terminal has its own entry.
 */
export function startableFromWindow(c: CommandView): boolean {
  return isStartable(c) || callOf(c) === "terminal.new";
}

/**
 * What a subagent's view does not start from the keyboard, the palette or a command
 * button: the thread's menu, its composer's controls, and the card's rows that act on it,
 * which the view leaves out. The thread stays selected, so the daemon lists them: this is
 * the view's own read-only rule. The sidebar row's menu stays, as it names its thread and
 * runs by name.
 */
const notInSubagent: ReadonlySet<string> = new Set([
  "composer.history",
  "git.pull",
  "git.push",
  "thread.archive",
  "thread.fork",
  "thread.interrupt",
  "thread.move.open",
  "thread.pin",
  "thread.regenerate-name",
  "thread.remove",
  "thread.rename",
  "thread.restart",
  "thread.run-in",
  "thread.set-effort",
  "thread.set-mode",
  "thread.set-model",
  "thread.snooze",
  "thread.snooze.default",
  "thread.stop-waiting",
  "thread.unread",
  "thread.unsnooze",
]);

/** Whether the GUI can start this command here (see contextSupplied, notInSubagent). */
export function isStartable(c: CommandView): boolean {
  const call = callOf(c);
  if (has(notInSubagent, call) && getViewing() !== null) return false;
  return c.available || contextSupplied.has(call);
}

/**
 * Whether the palette lists this command: startable here, and not one the daemon marks
 * NoPalette (Command.no_palette: queries, model and CLI verbs, opaque-id prompts, Ember's
 * task board; internal/command/palette_test.go keeps the list). thread.run-in only for a
 * thread with somewhere else to run, thread.new-like only for one with a project or
 * workspace, thread.snooze only for one not snoozed and thread.unsnooze only for one that is or that the daemon woke, thread.stop-waiting not for Ember's, thread.unread only for one idle at its prompt (lib/threadRow,
 * lib/markUnread; the daemon's availability is the same rule, this keeps a list
 * fetched before the thread changed honest), thread.move.open only for one the move picker
 * takes (lib/move canMove), file.save only over a tab that is editing, a command with a live
 * pick list (palette/liveArgs) only with something to pick, and the layout's commands only
 * where the layout lets them run (shell/paletteGates).
 */
export function inPalette(c: CommandView): boolean {
  const call = callOf(c);
  if (call === "thread.run-in" && !canRunElsewhere(activeThread())) return false;
  if (call === "thread.new-like" && !canNewLike(activeThread())) return false;
  // thread.snooze and thread.unsnooze: a snoozed or saved thread lists the second, a woken one both, any other the first.
  const active = activeThread();
  const snoozed = active !== undefined && isSnoozed(active);
  if (call === "thread.snooze" && snoozed) return false;
  if (call === "thread.unsnooze" && !snoozed && statusLine(active).kind !== "snoozeEnded") return false;
  // thread.stop-waiting: not in Ember's chat, which refuses it (the daemon's rule; the list may be of the thread shown before).
  if (call === "thread.stop-waiting" && activeThread()?.resident !== undefined) return false;
  // thread.unread: only for a thread idle at its prompt (lib/markUnread; the daemon's rule, for a list fetched before it changed).
  if (call === "thread.unread" && !canMarkUnread(activeThread())) return false;
  // thread.move.open: not for an archived, resident or moving thread either (lib/move canMove).
  if (call === "thread.move.open" && !canMoveThread(getUiContext().activeThreadId)) return false;
  // file.save: only with a File tab editing in front of it.
  if (call === "file.save" && !canSaveFile()) return false;
  // file.search and its steps: only with a File tab that can search on screen.
  if (has(fileScoped, call) && !canSearchFile()) return false;
  // page.find and its steps: only with a page that can be searched on screen.
  if (has(pageScoped, call) && !canSearchPage()) return false;
  // Switch Space with one space, Delete Theme with no theme of the user's: nothing to pick.
  if (!hasLiveChoices(call)) return false;
  // Remove Space on the last space, Split Pane on a pane with one tab: the daemon refuses them.
  if (!layoutAllows(call, useLayoutStore.getState())) return false;
  return isStartable(c) && !c.noPalette;
}

function activeThread() {
  return useThreadsStore.getState().byId[getUiContext().activeThreadId];
}

/** Presenters that also replace the palette's arg prompts when the command is picked there. */
const paletteSupplied: ReadonlySet<string> = new Set(["thread.new", "thread.new-like", "thread.interrupt", "thread.run-in", "thread.move.open", "thread.snooze", "project.clone", "project.create", "project.github.publish", "workspace.new", "theme.open"]);

/**
 * Commands that share their chords with another (internal/command SharedChords): they run
 * only while the keyboard is in their place, where they win over it, so cmd+f finds in the
 * terminal in a terminal, in the file in a File tab, in the page in a plugin's, and in the
 * thread everywhere else.
 * Decided by where the keyboard is, not by availability: the list can be a debounce behind
 * a focus change.
 */
const terminalScoped: ReadonlySet<string> = new Set(["terminal.find", "terminal.find.next", "terminal.find.previous"]);
const fileScoped: ReadonlySet<string> = new Set(["file.search", "file.search.next", "file.search.previous"]);
const pageScoped: ReadonlySet<string> = new Set(["page.find", "page.find.next", "page.find.previous"]);

let bindingCache: { commands: readonly CommandView[]; inSubagent: boolean; map: Map<string, CommandView> } | null = null;

/**
 * chord -> command, from Command.keybindings. Only startable commands bind; a terminal's own
 * are in terminalCommand. Cached per list and per subagent view (isStartable reads it, and
 * the list is re-read a debounce after the view changes).
 */
export function commandBindings(commands: readonly CommandView[]): Map<string, CommandView> {
  const inSubagent = getViewing() !== null;
  if (bindingCache?.commands === commands && bindingCache.inSubagent === inSubagent) return bindingCache.map;
  const map = new Map<string, CommandView>();
  for (const c of commands) {
    if (!startableFromWindow(c) || [terminalScoped, fileScoped, pageScoped].some((s) => has(s, callOf(c)))) continue;
    for (const k of c.keybindings) {
      const chord = normalizeChord(k);
      if (chord && !map.has(chord)) map.set(chord, c);
    }
  }
  bindingCache = { commands, inSubagent, map };
  return map;
}

const scopedCache = new Map<ReadonlySet<string>, { commands: readonly CommandView[]; map: Map<string, CommandView> }>();

/** The command of `scope` this chord runs (any chord with cmd, ctrl or alt). */
function scopedCommand(scope: ReadonlySet<string>, chord: string): CommandView | undefined {
  if (!/^(cmd|ctrl|alt)\+/.test(chord)) return undefined;
  const { commands } = useCommandsStore.getState();
  let cache = scopedCache.get(scope);
  if (cache?.commands !== commands) {
    const map = new Map<string, CommandView>();
    for (const c of commands) {
      if (!has(scope, callOf(c))) continue;
      for (const k of c.keybindings) {
        const bound = normalizeChord(k);
        if (bound && !map.has(bound)) map.set(bound, c);
      }
    }
    cache = { commands, map };
    scopedCache.set(scope, cache);
  }
  return cache.map.get(chord);
}

/**
 * The command of terminalScoped this chord runs in a terminal. Any chord with cmd, ctrl or
 * alt: unlike a command's chord in a shell (terminalYieldable), a user who binds ctrl+f here
 * means this terminal's find, not the program's. A bare key stays the program's.
 */
function terminalCommand(chord: string): CommandView | undefined {
  return scopedCommand(terminalScoped, chord);
}

/**
 * The command of fileScoped this chord runs with the keyboard in a File tab that can search
 * (its code, its editor, its header; not a text field of its own, whose keys are its own,
 * nor the editor's find and replace panel). Rebind file.search away and cmd+f there is the
 * editor's own find again in edit mode (codeEditorChords), the thread's in view mode.
 */
function fileCommand(e: KeyboardEvent, target: Element | null, code: boolean, chord: string): { command: CommandView; tab: string } | undefined {
  if (!code && isEditable(target)) return undefined;
  if (keyTarget(e)?.closest("[data-search-panel]")) return undefined;
  const command = scopedCommand(fileScoped, chord);
  const tab = command ? fileFindTabAt(target) : null;
  return command && tab !== null ? { command, tab } : undefined;
}

/**
 * The command of pageScoped this chord runs in a plugin's page. The page's own keys come over
 * the port (components/plugin/usePageFind.ts); the keymap has those pressed with the keyboard on
 * the page's tab but not in a text field there.
 */
export function pageCommand(chord: string): CommandView | undefined {
  return scopedCommand(pageScoped, chord);
}

/**
 * Commands for the File tab's code editor: it yields their chords, a prompt or a shell does
 * not. cmd+S in a prompt belongs to its prompt history picker, and a save must not leave a
 * file from a field the user was typing something else in.
 */
const editorOnly: ReadonlySet<string> = new Set(["file.save"]);

/**
 * The command a focused terminal (a terminal tab or the quick terminal) or thread prompt
 * ([data-chord-yield]) yields this chord to (see terminalYieldable), so
 * thread.rename, cmd+j and cmd+t still fire while typing to Claude or a shell. The code
 * editor (`code`) yields the same, and its own commands.
 */
function terminalYields(chord: string, code = false): CommandView | undefined {
  if (!terminalYieldable(chord)) return undefined;
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c && (code || !has(editorOnly, callOf(c))) ? c : undefined;
}

/**
 * Commands whose chords also leave a focused text field (the settings search, which the
 * settings sheet focuses on open; a filter box): back and forward, as in Safari, and the
 * settings toggle, so cmd+, closes the sheet it just opened; and dictation, so a chord bound
 * to it works in the pull request review dialog's comment box (a plain textarea); and search.open, which works from
 * anywhere (a thread's find bar included); and thread.needs.next, so the next Needs you popup opens from
 * the one before's reason field, as the view action it was did. Only cmd chords that do not move or delete text
 * (a user may rebind these to cmd+arrow).
 */
const fieldYielded: ReadonlySet<string> = new Set(["view.back", "view.forward", "settings.open", "dictation.toggle", "search.open", "thread.needs.next"]);

/** A chord that moves or deletes text in a field (cmd+arrows, cmd+backspace, …). */
function editingChord(chord: string): boolean {
  return /\+(arrow\w+|backspace|delete|home|end|enter|tab)$/.test(chord);
}

/** The command a focused text field yields this chord to (see fieldYielded). */
function fieldYields(chord: string): CommandView | undefined {
  if (!terminalYieldable(chord) || editingChord(chord)) return undefined;
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c && has(fieldYielded, callOf(c)) ? c : undefined;
}

/** The view actions that run over any modal dialog: the window's zoom, which changes nothing behind it. */
const modalZoom: ReadonlySet<string> = new Set(["cmd+=", "cmd+shift+=", "cmd+-", "cmd+0"].map((c) => normalizeChord(c) ?? c));

/** The view actions that run while the command palette is open: cmd+k closes it, zoom. The rest act on the window behind it. */
const paletteViewChords: ReadonlySet<string> = new Set([...modalZoom, normalizeChord("cmd+k") ?? "cmd+k"]);

/** Commands whose chords run over any modal dialog: they act on the focused field or composer (a composer can sit in a dialog). */
const modalAlways: ReadonlySet<string> = new Set(["dictation.toggle", "composer.history"]);

/**
 * Commands whose chords also run over a page modal (pageModal): the window's own pages and
 * Find, so cmd+, closes Settings, cmd+/ closes Help, cmd+[ steps back out of a sheet and
 * cmd+shift+n steps through the Needs you popups; and cmd+t, whose new terminal takes the
 * keyboard and closes the sheet over it.
 */
const modalPage: ReadonlySet<string> = new Set(["settings.open", "view.usage", "help.open", "help.open shortcuts", "view.back", "search.open", "thread.needs.next", "terminal.new"]);

/** A modal that is one of the window's pages (a sheet: Settings, Themes, Usage, a Needs you popup; or Help): cmd+k opens the palette over it. */
export function pageModal(modal: Element): boolean {
  return modal.matches('[data-size="sheet"], [data-testid="help-overlay"]');
}

/** A native click must respect the same dialog boundary as its key. */
export function modalAllowsCommand(call: string, modal: Element): boolean {
  return has(modalAlways, call) || (pageModal(modal) && has(modalPage, call));
}

/**
 * A key while a modal dialog other than the palette is on top (lib/modalFocus.ts topModal).
 * Nothing behind the dialog acts: only the zoom chords, cmd+k over a page modal, and the
 * commands of modalAlways (and of modalPage over a page modal) run, from a text field only
 * when its keys yield them (as fieldYields). Every other key is left to the dialog, unprevented.
 */
function modalKey(e: KeyboardEvent, chord: string, modal: HTMLElement): void {
  const page = pageModal(modal);
  const action = viewActionMap.get(chord);
  if (action) {
    if (modalZoom.has(chord) || (page && action.run === togglePalette)) {
      e.preventDefault();
      e.stopPropagation();
      action.run();
    }
    return;
  }
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  if (!c || !modalAllowsCommand(callOf(c), modal)) return;
  const target = e.target instanceof Element ? e.target : null;
  if (isEditable(target) ? !terminalYieldable(chord) || editingChord(chord) : !chordFires(chord, target)) return;
  e.preventDefault();
  e.stopPropagation();
  startCommand(c);
}

/**
 * What the File tab's code editor keeps for itself: the cmd chords of the library's keymap
 * (@pierre/diffs editor/command.js) that the app also binds or could. Its other cmd chords
 * are clipboard and history (terminalYieldable) or move the caret (editingChord).
 */
const codeEditorChords: ReadonlySet<string> = new Set(["cmd+f", "cmd+alt+f", "cmd+g", "cmd+shift+g", "cmd+d", "cmd+[", "cmd+]", "cmd+/"]);

/**
 * Whether the keys go to the File tab's code editor (or its find field): the host is what
 * `e.target` shows, the shadow root holds what has focus. Like a thread prompt, it types
 * and yields the cmd chords bound to commands (cmd+s among them), but not its own.
 */
function inCodeEditor(e: KeyboardEvent, target: Element | null): boolean {
  return Boolean(target?.closest("[data-code-editor]")) && isEditable(keyTarget(e));
}

/** The chord is bound to one of `names`. */
function chordOf(chord: string, names: ReadonlySet<string>): boolean {
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c !== undefined && has(names, callOf(c));
}

/** Some listed command declares the chord, whether or not it is available in this context. */
function declaredChord(chord: string): boolean {
  return useCommandsStore.getState().commands.some((c) => c.keybindings.some((k) => normalizeChord(k) === chord));
}

/** True when the chord must reach the app even while xterm has focus. */
export function isGlobalChord(chord: string): boolean {
  return viewActionMap.has(chord) || terminalCommand(chord) !== undefined || terminalYields(chord) !== undefined;
}

/**
 * Opens the "Run in…" picker for a thread with somewhere else to run (lib/threadRow
 * canRunElsewhere). False otherwise, so the command falls back to its default presentation.
 */
export function openRunInPicker(threadId: string): boolean {
  if (!canRunElsewhere(useThreadsStore.getState().byId[threadId])) return false;
  const ui = useUiStore.getState();
  const returnTo = ui.palette.open ? ui.palette.returnTo : ui.focus;
  // Deferred: picked inside the palette, the palette closes after the presenter runs.
  queueMicrotask(() => {
    useUiStore.getState().openRunInPicker(threadId, returnTo);
  });
  return true;
}

/** Starts inline rename of the active thread's sidebar row. */
export function beginRename(threadId: string | null = getUiContext().activeThreadId || null): boolean {
  if (!threadId || !useThreadsStore.getState().byId[threadId]) return false;
  renameInSidebar(threadId);
  return true;
}

/**
 * GUI presentations of specific registry commands, by call: a row's own ("pane.focus left"), as
 * its command's does not know its args. The command still runs through the
 * registry (thread.rename is invoked when the inline edit is committed); this only
 * replaces the generic palette prompt. Return false to fall back to the default.
 */
const commandPresenters: Readonly<Record<string, (args?: Readonly<Record<string, string>>) => boolean>> = {
  // While a setup runs there is no Claude to interrupt: Cancel has that place, on its key too.
  "thread.interrupt": () => presentInterrupt(),
  "thread.rename": () => beginRename(),
  // The project picker, then the composer; the composer invokes thread.new.
  "thread.new": () => {
    openNewThreadPicker();
    return true;
  },
  // "New thread on this branch": the composer prefilled with the active thread's set,
  // branch, primary, workspace and mode; it invokes thread.new-like.
  "thread.new-like": () => composeLike(getUiContext().activeThreadId),
  // "Run in…": the picker of the active thread's other places to run; it invokes thread.run-in.
  "thread.run-in": () => openRunInPicker(getUiContext().activeThreadId),
  // The move picker under the active thread's crumb (a thread without a project); its Move invokes thread.move.
  "thread.move.open": () => openMovePicker(getUiContext().activeThreadId),
  // Snooze: the custom date dialog for the active thread (the menus offer presets), or
  // unsnooze it when it is snoozed (thread.unsnooze).
  "thread.snooze": () => presentSnooze(getUiContext().activeThreadId),
  // Snooze to Default (cmd+shift+s): the default preset's time as the menu computes it, through
  // thread.snooze like a menu pick (stores/snoozeDefault.ts).
  "thread.snooze.default": () => presentSnoozeDefault(getUiContext().activeThreadId),
  // The Add Project dialog; its tabs call ProjectService.Register (project.add's CLI form with
  // a folder), stream ProjectService.Clone (project.clone's CLI form), or invoke project.create.
  // project.add's optional path is never prompted for. project.clone opens it on the GitHub tab.
  "project.add": () => {
    openAddProject();
    return true;
  },
  "project.clone": () => {
    openAddProject("github");
    return true;
  },
  // The New tab invokes project.create itself; from the palette it opens the dialog there.
  "project.create": () => {
    openAddProject("new");
    return true;
  },
  // The publish dialog (owner and visibility pickers) for the active project; it
  // invokes project.github.publish.
  "project.github.publish": () => openPublishDialog(getUiContext().activeProjectId),
  // The New workspace dialog (a name and its projects); it invokes workspace.new.
  "workspace.new": () => openNewWorkspaceDialog(),
  // Window-local: only this window opens, without a round trip (the CLI and palette
  // reach every window through UiIntent.ShowView instead).
  "settings.open": () => toggleView("settings"),
  // The Usage page: window-local like settings.open, and like it a toggle here (toggleView).
  "view.usage": () => toggleView("usage"),
  // The Themes page, window-local like settings.open, on the slot given or the one in use (its
  // slot chips switch; the palette's prompts are skipped). The CLI's theme open [--slot] reaches
  // every window through ShowView "themes[.slot]". With a theme the daemon runs it: it may
  // copy a curated theme before the editor opens.
  "theme.open": (args) => {
    if (args?.theme) return false;
    const slot = args?.slot;
    openThemes(slot === "dark" || slot === "light" ? slot : undefined);
    return true;
  },
  "help.open": () => {
    toggleHelp();
    return true;
  },
  "help.open shortcuts": () => {
    toggleHelp("shortcuts");
    return true;
  },
  // Window-local: this window's own focus history (shell/focusHistory.ts; the CLI's view.back
  // and view.forward reach every window through ShowView).
  "view.back": () => {
    historyCommand(-1);
    return true;
  },
  "view.forward": () => {
    historyCommand(1);
    return true;
  },
  // Window-local too: this window's sidebar order (the CLI's reach every window).
  "thread.previous": () => {
    jumpToNeighbour(-1);
    return true;
  },
  "thread.next": () => {
    jumpToNeighbour(1);
    return true;
  },
  // Window-local: this window's Needs you popups (the CLI's reaches every window through
  // ShowView). Nothing visible when none waits, but before the first draw, where it says so.
  "thread.needs.next": () => {
    if (!nextAttention() && !shellDrawn()) notify({ level: "info", title: "No threads need attention" });
    return true;
  },
  // Window-local: this window opens the unread thread that changed last, in any space
  // (stores/finishedNext.ts; the CLI's reaches every window through ShowView). Nothing when none is.
  "thread.finished.next": () => {
    openNextFinished();
    return true;
  },
  // Window-local: this window leaves its subagent view (Escape, the
  // view's back buttons, the palette). The CLI's reaches every window through ShowView.
  "thread.agent.up": () => {
    leaveSubagent();
    return true;
  },
  // Window-local: this window's thread info card, or its overlay on a narrow pane, focused
  // when a key started it (the CLI's reaches every window through ShowView).
  "view.thread-info": () => {
    toggleThreadInfo(lastInputWasKeyboard());
    return true;
  },
  // Window-local: the full screen pane (shell/fullscreen.ts); the CLI's reaches every window
  // through ShowView. Nothing before the first draw.
  "pane.fullscreen": (args) => !shellDrawn() || presentFullscreen(args),
  // Window-local: the focused composer's Previous prompts picker, else the palette's
  // prompts page (stores/promptHistory.ts). The CLI's reaches every window through ShowView.
  "composer.history": () => presentPromptHistory(),
  // Window-local: the palette's file finder over the selected thread (stores/fileFinder.ts).
  // The CLI's reaches every window through ShowView.
  "file.find": () => presentFileFinder(),
  // Window-local: the same finder in its Text mode (Search in Files…). The CLI's reaches every window through ShowView.
  "file.find.text": () => presentTextFinder(),
  // Window-local, and only here: saves the File tab in front (stores/fileEdit.ts). The daemon
  // refuses every other caller, so an agent cannot save a user's half-typed draft.
  "file.save": () => presentFileSave(),
  // Window-local: the find bar of the thread in the content pane, or a step through its
  // matches (stores/threadFind.ts). The CLI's reach every window through ShowView.
  "thread.find": () => presentThreadFind("open") || true,
  "thread.find.next": () => presentThreadFind("next") || true,
  "thread.find.previous": () => presentThreadFind("previous") || true,
  // Window-local: the find bar of the terminal with the keyboard, or a step through its
  // matches (stores/terminalFind.ts). The CLI's reach every window through ShowView.
  "terminal.find": () => presentTerminalFind("open") || true,
  "terminal.find.next": () => presentTerminalFind("next") || true,
  "terminal.find.previous": () => presentTerminalFind("previous") || true,
  // Window-local: the find bar of the File tab with the keyboard, or a step through its
  // matches (stores/fileFind.ts). The CLI's reach every window through ShowView.
  "file.search": () => presentFileFind("open") || true,
  "file.search.next": () => presentFileFind("next") || true,
  "file.search.previous": () => presentFileFind("previous") || true,
  // Window-local: the page's find bar. They sit in the palette only while such a page is on screen.
  "page.find": () => presentPageFind("open") || true,
  "page.find.next": () => presentPageFind("next") || true,
  "page.find.previous": () => presentPageFind("previous") || true,
  // Window-local: the palette's Find dialog over every thread (stores/threadSearch.ts), from
  // any view, on the search `id` names (the sidebar's search row). The CLI's reaches every
  // window through ShowView.
  "search.open": (args) => presentSearch(args?.id),
  // Window-local: the palette's Go to Thread page (stores/gotoThread.ts), from any view. The
  // CLI's reaches every window through ShowView.
  "thread.goto": () => presentGotoThread(),
  // Window-local: the palette's Go to Pull Request page (stores/gotoPullRequest.ts), from any
  // view. The CLI's reaches every window through ShowView.
  "pr.goto": () => presentGotoPullRequest(),
  // Window-local: dictation into the focused composer, else the one dictating (it stops),
  // else the content pane's (stores/dictation.ts). The CLI's reaches every window through ShowView.
  "dictation.toggle": () => presentDictationToggle(),
  // Like cmd+k: opens this window's palette without a round trip. Deferred so that
  // picking it inside the palette (which closes after a presenter runs) reopens it.
  "palette.open": () => {
    queueMicrotask(() => {
      useUiStore.getState().openPalette();
    });
    return true;
  },
  // app.update shows its progress in the update dialog (it checks, then downloads what it
  // found). app.restart has no presenter: the registry's confirm flow asks (with the
  // live-thread count).
  "app.update": () => {
    openUpdateDialog({ check: true });
    return true;
  },
};

/**
 * A plugin surface's show command (plugin.<plugin>.show.<surface>), window-local: this window
 * opens the surface's tab for its selection (a sheet over the window closes). The CLI's runs on the daemon and reaches windows as a ShowView.
 */
function presentPluginShow(name: string): boolean {
  const m = allSurfaces().find((s) => s.showCommand === name);
  return m ? showView(`panel.${m.kind}`) : false;
}

/** thread.interrupt on the selected thread: false for a thread with no setup running, which the daemon interrupts as usual. */
function presentInterrupt(): boolean {
  const sel = useUiStore.getState().selection;
  const setup = sel.kind === "thread" ? useThreadsStore.getState().byId[sel.id]?.setup : null;
  if (sel.kind !== "thread" || setup?.phase !== "running") return false;
  if (setup.background) void cancelSetup(sel.id);
  return true;
}

/** Whether this window presents the command itself in the shell (a presenter here or in shell/keyPresenters.ts). */
export function hasShellPresenter(name: string): boolean {
  return name in SHELL_PRESENTERS || name in commandPresenters;
}

/** Runs the presenter of a call (callOf), if it has one; false means "invoke it normally". `args`: beyond the call's own. */
export function presentCommand(name: string, args?: Readonly<Record<string, string>>): boolean {
  // The window's key table (shell/keyPresenters.ts); before the first draw there is no pane to act on.
  if (shellDrawn()) {
    const shell = presentShellCommand(name, args);
    if (shell !== undefined) return shell;
  } else if (name in SHELL_PRESENTERS && !(name in commandPresenters)) {
    return true;
  }
  return commandPresenters[name]?.(args) ?? presentPluginShow(name);
}

/** Picked in the palette: runs its presenter instead of the arg prompts, if it has that kind. */
export function presentInPalette(name: string): boolean {
  return paletteSupplied.has(name) && presentCommand(name);
}

/**
 * Whether a command's chord fires for this key event: a key without cmd, ctrl or alt (a
 * bare Escape) only fires inside the content pane and outside elements that handle their
 * own keys ([data-keys-local], the docked prompts), so it never steals keys from lists,
 * dialogs or popovers.
 */
export function chordFires(chord: string, target: Element | null): boolean {
  if (/^(cmd|ctrl|alt)\+/.test(chord)) return true;
  // The floating card takes Escape first (ThreadInfoOverlay): it closes, and a subagent's view stays.
  if (chord === "escape" && useCardRoom.getState().overlayFor !== null) return false;
  return Boolean(target?.closest('[data-region="content"]')) && !target?.closest("[data-keys-local]");
}

/**
 * Invokes a command started in this window (a chord, the palette, a CommandButton), toasting
 * the result: the palette or the chord leaves nothing on screen that shows it (a command
 * whose result shows itself is quiet in runCommandForResult).
 */
export function invokeStarted(name: string, args: Record<string, string> = {}, ctx: UiContextView = getUiContext()): void {
  void runCommandForResult(name, args, { ctx });
}

/** Starts a command from the keyboard or palette: prompts for args it needs, else invokes. */
export function startCommand(c: CommandView, args?: Readonly<Record<string, string>>): void {
  const call = callOf(c);
  if (presentCommand(call, args)) return;
  if (promptedArgs(c).length > 0) useUiStore.getState().openPalette("", call);
  else invokeStarted(c.name, { ...c.given });
}

/** startCommand for a command by name, or a row by its call, when it is available in the current context. `args` reach its presenter. */
export function startCommandNamed(call: string, args?: Readonly<Record<string, string>>): boolean {
  const c = useCommandsStore.getState().commands.find((x) => callOf(x) === call && isStartable(x));
  if (c) startCommand(c, args);
  return c !== undefined;
}

function isEditable(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.closest("[data-terminal-host]")) return false; // xterm's hidden textarea
  // isContentEditable, spelled out for DOMs without it (jsdom).
  const editableText = el.isContentEditable || el.closest('[contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]') !== null;
  return editableText || el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement;
}

/** What handles F2 itself (a rename or edit of its own): handleKeyDown leaves the key to it. */
const F2_OWNER = '[data-shell-list], [data-testid="space-tab"], [aria-keyshortcuts~="F2"], [data-keys-local]';

/** An open layer that takes Escape for itself: a menu, a popover, a select's list. */
const ESCAPE_LAYER = '[role="menu"][data-state="open"], [data-slot="popover-content"][data-state="open"], [data-slot="select-content"][data-state="open"]';

/**
 * What has its own use for Escape where the keyboard is: a text field (the rename field, a
 * deny reason, a find bar), a prompt with its completion or history card open (the editor
 * names the card: aria-controls; a tab's names its panel), a docked ask ([data-keys-local]),
 * and a terminal or the code editor, where Escape is the program's (vim).
 */
const ESCAPE_OWNER = 'input, textarea, select, [aria-controls]:not([role="tab"]), [data-keys-local], [data-terminal-host], [data-code-editor]';

/**
 * Whether the put-away Undo toast takes this cmd+z or Escape. Neither under a dialog or the
 * palette. cmd+z: from the untouched composer a put-away leaves, but not once the user has typed
 * in a field since the toast showed (the field's undo is wanted then). Escape: only where
 * nothing else on screen owns it (ESCAPE_LAYER, ESCAPE_OWNER, an inline rename); from a bare
 * prompt or a pane body the toast takes it.
 */
function undoTakes(chord: string, target: Element | null): boolean {
  if (topModal() !== null) return false;
  if (chord === UNDO_CHORD) return !(undoFieldEdited() && (isEditable(target) || target?.closest("[data-terminal-host], [data-code-editor]")));
  if (document.querySelector(ESCAPE_LAYER) !== null || useUiStore.getState().renamingThreadId !== null) return false;
  return !target?.closest(ESCAPE_OWNER);
}

/**
 * Key precedence:
 *  0. While the put-away Undo toast shows (stores/putAwayUndo.ts): cmd+z runs its Undo and
 *     Escape closes it, before everything below, a focused prompt or pane included; but not
 *     under a dialog or the palette, not cmd+z once a field was typed in since the toast
 *     showed, nor Escape where a menu, a field, a card or a terminal has a use for it (see
 *     undoTakes). Otherwise both go on as below.
 *  1. A modal dialog on top (not the palette): only zoom, cmd+k over a page, and the few
 *     commands modalKey lets through run; nothing acts on the window behind it.
 *  2. Global view actions (cmd+k, cmd+b, cmd+1..9, ctrl+cmd+1..9,
 *     zoom) win (cmd+1..9 belong to the project picker while it is open); with the palette
 *     open, only cmd+k and zoom.
 *  3. A focused terminal, a thread prompt's text ([data-chord-yield]) or the File tab's code
 *     editor consumes everything else, except cmd chords bound to commands (see
 *     terminalYields); the editor keeps its own (see codeEditorChords). In a terminal its
 *     own commands come first (see terminalCommand).
 *  4. A focused text field (palette input, rename field) consumes everything else, except
 *     the cmd chords of the commands it yields to (back, forward, settings, dictation and
 *     search; see fieldYielded) outside the palette.
 *  5. Command keybindings from CommandService.List for the current context; then F2 renames
 *     the selected thread (in the sidebar's list, a space tab or an editable plugin row, the
 *     element's own F2 does; see F2_OWNER).
 */
export function handleKeyDown(e: KeyboardEvent): void {
  if (e.isComposing || e.defaultPrevented) return;
  // A keybinding recorder (settings page) captures every chord, reserved ones included.
  if (e.target instanceof Element && e.target.closest("[data-key-recorder]")) return;
  const chord = chordFromEvent(e);
  if (!chord) return;
  if (undoShowing() && (chord === UNDO_CHORD || chord === "escape") && undoTakes(chord, e.target instanceof Element ? e.target : null)) {
    e.preventDefault();
    e.stopPropagation();
    if (chord === UNDO_CHORD) runUndo();
    else dismissUndo();
    return;
  }
  // A dialog over the window: nothing behind it acts (modalKey). The palette keeps the rules below.
  const modal = topModal();
  if (modal && !modal.matches('[data-region="palette"]')) {
    modalKey(e, chord, modal);
    return;
  }
  // cmd+1..9 jump only where their numbers can show (keys/jumpHold.ts): not with the palette open (the
  // project picker handles them itself for its rows), a thread being renamed, or a dialog over the window.
  if (!digitsJumpToThreads(useUiStore.getState()) && /^cmd\+[1-9]$/.test(chord)) return;
  const action = viewActionMap.get(chord);
  if (action) {
    // Behind the palette only cmd+k (which closes it) and zoom: cmd+b, ctrl+cmd+1..9 would change the window under it.
    if (useUiStore.getState().palette.open && !paletteViewChords.has(chord)) return;
    e.preventDefault();
    e.stopPropagation();
    action.run();
    return;
  }
  const target = e.target instanceof Element ? e.target : null;
  const shell = Boolean(target?.closest("[data-terminal-host]"));
  const code = inCodeEditor(e, target);
  const inFile = useUiStore.getState().palette.open ? undefined : fileCommand(e, target, code, chord);
  if (inFile) {
    e.preventDefault();
    e.stopPropagation();
    startCommand(inFile.command);
    return;
  }
  const inPage = useUiStore.getState().palette.open || isEditable(target) || pageFindAt(target) === null ? undefined : pageCommand(chord);
  if (inPage) {
    e.preventDefault();
    e.stopPropagation();
    startCommand(inPage);
    return;
  }
  // The editor's find and replace panel (the library's) opening: the tab's bar hands it the query.
  if (code && chord === "cmd+alt+f") {
    const tab = fileFindTabAt(target);
    if (tab !== null) handOffFileFind(tab);
  }
  if (code && (codeEditorChords.has(chord) || editingChord(chord))) return;
  // Only the prompt's text yields: a composer button or picker keeps the usual keys
  // (F2 renames).
  if (shell || code || (isEditable(target) && target?.closest("[data-chord-yield]"))) {
    if (useUiStore.getState().palette.open) return;
    const yielded = (shell ? terminalCommand(chord) : undefined) ?? terminalYields(chord, code);
    if (yielded) {
      e.preventDefault();
      e.stopPropagation();
      startCommand(yielded);
    } else if (terminalYieldable(chord) && !chordOf(chord, editorOnly) && (shell || declaredChord(chord) || (useCommandsStore.getState().contextKey === null && !editingChord(chord)))) {
      // Focusing a shell or selecting a thread changes the context (a Projects-page shell
      // brings its worktree): cmd+t or cmd+r right after it must not be lost to the
      // debounced re-list. In a prompt only for a chord some command declares: the
      // others edit (cmd+arrows, cmd+backspace) and must not be held. Before the first
      // list (the window opens on the composer, its prompt focused) nothing is declared
      // yet: a chord that does not edit waits for it, as it would outside the prompt.
      startWhenListed(e, chord, shell);
    }
    return;
  }
  if (useUiStore.getState().palette.open) return;
  if (isEditable(target)) {
    const yielded = fieldYields(chord);
    if (yielded) {
      e.preventDefault();
      e.stopPropagation();
      startCommand(yielded);
    }
    return;
  }
  const cmd = commandBindings(useCommandsStore.getState().commands).get(chord);
  if (cmd && chordFires(chord, target)) {
    e.preventDefault();
    e.stopPropagation();
    startCommand(cmd);
    return;
  }
  // F2 renames the selected thread, after a command the user bound to f2 (where a bare key fires:
  // chordFires). Not where the keyboard is on something F2 renames itself: the sidebar's list (the
  // row under its cursor; ThreadListbox), a space tab, an editable plugin row, a [data-keys-local].
  if (chord === "f2" && !target?.closest(F2_OWNER) && beginRename()) {
    e.preventDefault();
    e.stopPropagation();
    return;
  }
  if (/^(cmd|ctrl|alt)\+/.test(chord)) startWhenListed(e, chord);
}

/**
 * Clicking a worktree and pressing cmd+n at once beats the debounced re-list: when the
 * list is for an older context, re-list now and look the chord up again. Nothing happens
 * when the list is current (the chord is simply unbound). A chord no command may bind is not
 * held: it is the surface's under it (a pull request's cmd+shift+c) or the browser's (cmd+c).
 */
function startWhenListed(e: KeyboardEvent, chord: string, shell = false): void {
  if (isTakenChord(chord)) return;
  const ctx = getUiContext();
  if (useCommandsStore.getState().contextKey === contextKey(ctx)) return;
  e.preventDefault();
  // Another refresh may abort this one (startup, context changes): wait for the list
  // for ctx from whichever refresh completes, not just this call.
  void refreshCommands(ctx)
    .then(() => whenListed(ctx))
    .then(() => {
      const late = (shell ? terminalCommand(chord) : undefined) ?? commandBindings(useCommandsStore.getState().commands).get(chord);
      if (late && contextKey(getUiContext()) === contextKey(ctx)) startCommand(late);
    });
}

/** Installs the global key handler (capture phase, ahead of xterm). */
export function installKeybindings(target: Window = window): () => void {
  target.addEventListener("keydown", handleKeyDown, { capture: true });
  // A field typed in while the Undo toast shows keeps its own cmd+z (undoTakes).
  target.addEventListener("input", noteFieldEdit, { capture: true });
  return () => {
    target.removeEventListener("keydown", handleKeyDown, { capture: true });
    target.removeEventListener("input", noteFieldEdit, { capture: true });
  };
}
