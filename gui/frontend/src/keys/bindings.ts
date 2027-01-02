import { callName, callOf, type CommandView, type UiContextView } from "@/api/command";
import { NEW_LIKE, NEXT_WAITING, SEARCH_TEXT, SNOOZE_DEFAULT, STOP_WAITING, UNSNOOZE } from "@/api/rowCalls";
import { promptedArgs } from "@/palette/args";
import { pickerAction } from "@/lib/promptHistory";
import { lastInputWasKeyboard } from "@/lib/inputModality";
import { statusLine } from "@/lib/statusLine";
import { canNewLike } from "@/lib/threadRow";
import { canMarkUnread } from "@/lib/markUnread";
import { refreshCommands, runCommandForResult, useCommandsStore, whenListed } from "@/stores/commands";
import { contextKey, getUiContext } from "@/stores/context";
import { sidebarThreadOrder } from "@/stores/shellList";
import { openAddProject } from "@/components/addproject/openAddProject";
import { composeLike, openNewThreadPicker } from "@/stores/compose";
import { openThreadPicker } from "@/components/thread/openMovePicker";
import { openPublishDialog } from "@/components/publish/openPublishDialog";
import { openEditWorkspaceDialog } from "@/components/workspaces/openEditWorkspace";
import { openNewWorkspaceDialog } from "@/components/workspaces/openNewWorkspace";
import { presentRemoveSpace } from "@/components/shell/openRemoveSpace";
import { openActionEditor } from "@/components/actions/openActionDialog";
import { useActionsStore } from "@/stores/actions";
import { windowReason } from "@/palette/picks/windowReasons";
import { allSurfaces } from "@/stores/plugins";
import { presentPromptHistory } from "@/stores/historyComposers";
import { canSaveFile } from "@/stores/fileEdit";
import { presentFileSave } from "@/stores/fileRequest";
import { presentFileFinder, presentTextFinder } from "@/stores/fileFinder";
import { canSearchPage, pageFindAt, presentPageFind } from "@/stores/pageFind";
import { presentTerminalFind } from "@/stores/terminalFind";
import { presentThreadFind } from "@/stores/threadFind";
import { presentSearch } from "@/stores/threadSearch";
import { presentGotoThread } from "@/stores/gotoThread";
import { presentGotoPullRequest } from "@/stores/gotoPullRequest";
import { presentMerge } from "@/components/pr/openMergeDialog";
import { presentComment, presentReview } from "@/components/pr/openPrTextDialogs";
import { pickToComment, pickToMerge, pickToRequestReview, pickToReview, presentPick } from "@/stores/prPick";
import { presentLink, pickToLink } from "@/stores/prLink";
import { presentRequestReview } from "@/components/pr/openRequestReview";
import { presentDictationToggle } from "@/stores/dictation";
import { cancelSetup } from "@/stores/setupActions";
import { presentSnooze } from "@/components/snooze/openSnoozeDialog";
import { presentSnoozeDefault } from "@/stores/snoozeDefault";
import { getViewing, leaveSubagent } from "@/stores/subagentView";
import { pageKeyMayStart, pageKeyOf } from "./pageKeys";
import { toggleThreadInfo, useCardRoom } from "@/stores/threadInfoOverlay";
import { useThreadsStore } from "@/stores/threads";
import { useSettingsStore, zoomUi } from "@/stores/settings";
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
import { dismissUndo, noteFieldEdit, runUndo, setUndoKeyRule, UNDO_CHORD, undoFieldEdited, undoMadeIn, undoShowing } from "@/stores/undoToast";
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
  "thread.edit",
  "thread.interrupt",
  "thread.move",
  "thread.pin",
  "thread.remove",
  "thread.rename",
  "thread.restart",
  "thread.snooze",
  "thread.unread",
  "thread.unsubscribe --all --shells",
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
 * task board; internal/command/palette_test.go keeps the list). Move Thread, Add and Remove Project and
 * the action commands only where the window has something to show for what is in front (palette/picks/windowReasons), thread.new --like only for one with a project or
 * workspace, thread.snooze --snoozed only for one not snoozed and --snoozed=false only for one that is or that the daemon woke, Stop Waiting not for Ember's, thread.unread only for one idle at its prompt (lib/threadRow,
 * lib/markUnread; the daemon's availability is the same rule, this keeps a list
 * fetched before the thread changed honest), file.write (cmd+S, Save File) only over a tab that is editing, a command with a live
 * pick list (palette/liveArgs) only with something to pick, and the layout's commands only
 * where the layout lets them run (shell/paletteGates).
 */
export function inPalette(c: CommandView): boolean {
  const call = callOf(c);
  // What the window has nothing to show for in front: thread.move for a thread with no move picker (lib/move canMove) and nowhere
  // else to run, Add Project to Thread for one with every project (palette/picks/windowReasons; a pick of one dims those).
  if (windowReason(call, getUiContext()) !== "") return false;
  if (call === NEW_LIKE && !canNewLike(activeThread())) return false;
  // Snooze and Unsnooze: a snoozed or saved thread lists the second, a woken one both, any other the first (and Snooze Thread).
  const active = activeThread();
  const snoozed = active !== undefined && isSnoozed(active);
  if ((call === "thread.snooze" || call === SNOOZE_DEFAULT) && snoozed) return false;
  if (call === UNSNOOZE && !snoozed && statusLine(active).kind !== "snoozeEnded") return false;
  // Stop Waiting: not in Ember's chat, which refuses it (the daemon's rule; the list may be of the thread shown before).
  if (call === STOP_WAITING && activeThread()?.resident !== undefined) return false;
  // thread.unread: only for a thread idle at its prompt (lib/markUnread; the daemon's rule, for a list fetched before it changed).
  if (call === "thread.unread" && !canMarkUnread(activeThread())) return false;
  // file.write: the window's Save File, only with a File tab editing in front of it.
  if (call === "file.write" && !canSaveFile()) return false;
  // page.find and its steps: only with a page that can be searched on screen. view.find file is
  // the same find, a File tab's page's, and is left to page.find's rows.
  if (has(fileScoped, call)) return false;
  if (has(pageScoped, call) && !canSearchPage()) return false;
  // Switch Space with one space, Delete Theme with no theme of the user's: nothing to pick.
  if (!hasLiveChoices(call, getUiContext())) return false;
  // Remove Space on the last space, Split Pane on a pane with one tab: the daemon refuses them.
  if (!layoutAllows(call, useLayoutStore.getState())) return false;
  return isStartable(c) && !c.noPalette;
}

function activeThread() {
  return useThreadsStore.getState().byId[getUiContext().activeThreadId];
}

/** Presenters that also replace the palette's arg prompts when the command is picked there. */
const paletteSupplied: ReadonlySet<string> = new Set(["thread.new", NEW_LIKE, "thread.interrupt", "thread.move", "thread.snooze", "project.add", "project.new", "project.publish", "workspace.new", "workspace.edit", "action.add", "theme.open", "file.write", "pr.merge", "pr.review", "pr.comment", "thread.pr.link"]);

/**
 * Commands that share their chords with another (internal/command SharedChords): they run
 * only while the keyboard is in their place, where they win over it, so cmd+f finds in the
 * terminal in a terminal, in the page in a page (a File tab's too), and in the thread everywhere
 * else.
 * Decided by where the keyboard is, not by availability: the list can be a debounce behind
 * a focus change.
 */
const terminalScoped: ReadonlySet<string> = new Set(["view.find terminal", "view.find terminal next", "view.find terminal previous"]);
const fileScoped: ReadonlySet<string> = new Set(["view.find file", "view.find file next", "view.find file previous"]);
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
 * The command of pageScoped this chord runs in a plugin's page. The page's own keys come over
 * the port (components/plugin/usePageFind.tsx); the keymap has those pressed with the keyboard on
 * the page's tab but not in a text field there.
 */
export function pageCommand(chord: string): CommandView | undefined {
  return scopedCommand(pageScoped, chord);
}

/**
 * Commands that a prompt or a shell does not yield their chords to: cmd+S in a prompt belongs to
 * its prompt history picker, and a save must not leave a file from a field the user was typing
 * something else in.
 */
const editorOnly: ReadonlySet<string> = new Set(["file.write"]);

/**
 * The command a focused terminal (a terminal tab or the quick terminal) or thread prompt
 * ([data-chord-yield]) yields this chord to (see terminalYieldable; a prompt also
 * promptYieldable), so thread.rename, cmd+j and cmd+t still fire while typing to Claude or a
 * shell.
 */
function terminalYields(chord: string, prompt = false): CommandView | undefined {
  if (!(prompt ? promptYieldable(chord) : terminalYieldable(chord))) return undefined;
  const c = commandBindings(useCommandsStore.getState().commands).get(chord);
  return c && !has(editorOnly, callOf(c)) ? c : undefined;
}

/**
 * macOS's own keys in a text field, the Emacs ones (caret, kill and yank, transpose, open
 * line), with or without shift: a prompt keeps them unless the user bound that very chord.
 */
const macTextCtrl: ReadonlySet<string> = new Set("abdefhklnoptvy".split("").flatMap((k) => [`ctrl+${k}`, `ctrl+shift+${k}`]));

/** The user bound this chord to a command in their settings, not a command's default. */
function userBound(chord: string): boolean {
  const { snapshot, schema } = useSettingsStore.getState();
  if (!snapshot || !schema) return false;
  return schema.fields.some((f) => {
    const v = f.key.startsWith("keybindings.") ? snapshot.values[f.key] : undefined;
    return v !== undefined && v !== f.defaultValue && normalizeChord(v) === chord;
  });
}

/**
 * A chord a thread prompt yields to the command bound to it: a cmd chord as a terminal does
 * (terminalYieldable), and unlike a terminal, whose program reads ctrl and alt, one without
 * cmd that types nothing. With ctrl, then, but not macOS's own keys in a text field
 * (macTextCtrl) or one that moves or deletes text (editingChord); alt without ctrl types a
 * character on many layouts (alt+e is a dead key), so not that. Either goes to the command
 * still when the user bound that very chord. A key an input method is composing never
 * comes here (handleKeyDown).
 */
export function promptYieldable(chord: string): boolean {
  if (terminalYieldable(chord)) return true;
  if (!/^(ctrl|alt)\+/.test(chord)) return false;
  return (chord.startsWith("ctrl+") && !macTextCtrl.has(chord) && !editingChord(chord)) || userBound(chord);
}

/**
 * Commands whose chords also leave a focused text field (the settings search, which the
 * settings sheet focuses on open; a filter box): back and forward, as in Safari, and the
 * settings toggle, so cmd+, closes the sheet it just opened; and dictation, so a chord bound
 * to it works in the pull request review dialog's comment box (a plain textarea); and Search Threads, which works from
 * anywhere (a thread's find bar included); and Next Thread Needing You, so the next Needs you popup opens from
 * the one before's reason field, as the view action it was did. Only cmd chords that do not move or delete text
 * (a user may rebind these to cmd+arrow).
 */
const fieldYielded: ReadonlySet<string> = new Set(["view.back", "view.forward", "settings.open", "dictation.toggle", SEARCH_TEXT, NEXT_WAITING]);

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
const modalPage: ReadonlySet<string> = new Set(["settings.open", "usage.open", "help.open", "help.open shortcuts", "view.back", SEARCH_TEXT, NEXT_WAITING, "terminal.new"]);

/** A modal that is one of the window's pages (a sheet: Settings, Themes, Usage, a Needs you popup; or Help): cmd+k opens the palette over it. */
export function pageModal(modal: Element): boolean {
  return modal.matches('[data-size="sheet"], [data-testid="help-overlay"]');
}

/**
 * Commands whose chords also run over a plugin page's dialog (PageDialogs.tsx): a page may refuse to
 * close its dialog as long as it answers, so cmd+w still closes its tab, with whatever question the
 * tab asks of unsaved text (stores/pageUnheld.ts).
 */
const modalPlugin: ReadonlySet<string> = new Set(["tab.close"]);

/** A native click must respect the same dialog boundary as its key. */
export function modalAllowsCommand(call: string, modal: Element): boolean {
  return has(modalAlways, call) || (pageModal(modal) && has(modalPage, call)) || (modal.matches("[data-plugin-dialog]") && has(modalPlugin, call));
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
  startFromKey(e, chord, c);
}

/**
 * One of `names` declares the chord, whether or not it is available here: on a list a context
 * behind, file.write is unavailable (no File tab editing) and so not among the bindings, yet its
 * chord is still no chord to hold for the re-list, which would take it from the prompt.
 */
function declaredBy(chord: string, names: ReadonlySet<string>): boolean {
  return useCommandsStore.getState().commands.some((c) => has(names, callOf(c)) && c.keybindings.some((k) => normalizeChord(k) === chord));
}

/** Some listed command declares the chord, whether or not it is available in this context. */
function declaredChord(chord: string): boolean {
  return useCommandsStore.getState().commands.some((c) => c.keybindings.some((k) => normalizeChord(k) === chord));
}

/** True when the chord must reach the app even while xterm has focus. */
export function isGlobalChord(chord: string): boolean {
  return viewActionMap.has(chord) || terminalCommand(chord) !== undefined || terminalYields(chord) !== undefined;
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
  // branch, primary, workspace and mode; it invokes thread.new --like.
  [NEW_LIKE]: () => composeLike(getUiContext().activeThreadId),
  // "Run Thread In…" for a thread with a project: the picker of its other places to run; for one
  // without, the move picker under its crumb ("Move Thread to a Project or Workspace…"). Both
  // invoke thread.move. Move Thread… gives the thread it picked.
  "thread.move": (args) => openThreadPicker(args?.thread || getUiContext().activeThreadId),
  // Snooze: the custom date dialog for the active thread (the menus offer presets), or
  // unsnooze it when it is snoozed (thread.snooze --snoozed=false).
  "thread.snooze": () => presentSnooze(getUiContext().activeThreadId),
  // Snooze to Default (cmd+shift+s): the default preset's time as the menu computes it, through
  // thread.snooze like a menu pick (stores/snoozeDefault.ts).
  [SNOOZE_DEFAULT]: () => presentSnoozeDefault(getUiContext().activeThreadId),
  // The Add Project dialog; its tabs call ProjectService.Register (project.add's CLI form with
  // a folder), stream ProjectService.Clone (project.add's CLI form with a repo), or invoke
  // project.new. project.add's optional path and repo are never prompted for, nor the tab it
  // opens on (from), which a chord may name.
  "project.add": (args) => {
    openAddProject(args?.from === "github" || args?.from === "new" ? args.from : "local");
    return true;
  },
  // The New tab invokes project.new itself; from the palette it opens the dialog there.
  "project.new": () => {
    openAddProject("new");
    return true;
  },
  // The Remove Space dialog, as the space tab's menu opens it; it invokes space.remove.
  "space.remove": (args) => presentRemoveSpace(args),
  // The publish dialog (owner and visibility pickers) for the project picked (palette/subjectPicks),
  // else the active one; it invokes project.publish.
  "project.publish": (args) => openPublishDialog(args?.project || getUiContext().activeProjectId),
  // The New workspace dialog (a name and its projects); it invokes workspace.new.
  "workspace.new": () => openNewWorkspaceDialog(),
  // The Edit Workspace dialog for the workspace picked (palette/subjectPicks), else the active one;
  // it invokes workspace.edit. A call that gives changes (a chord of the user's) runs as it is.
  "workspace.edit": (args) => {
    if (args && ["name", "add-project", "remove-project", "primary", "root"].some((k) => args[k])) return false;
    return openEditWorkspaceDialog(args?.workspace || getUiContext().activeWorkspaceId);
  },
  // The action editor for a new action of the project picked (palette/subjectPicks), else the
  // active one; it invokes action.add. Given a name or a command (a chord of the user's), the
  // command runs as it is.
  // Edit Action: the editor of the action the palette's list gave (palette/liveArgs), as its row on
  // the Projects page opens it; a call that gives changes runs them (presentAfterPrompts).
  "action.edit": (args) => {
    const action = args?.action ? useActionsStore.getState().byId[args.action] : undefined;
    if (!action || args?.name || args?.command) return false;
    openActionEditor({ mode: "edit", actionId: action.id, projectId: action.projectId, from: getUiContext().activeThreadId ? "thread" : "projects" });
    return true;
  },
  "action.add": (args) => {
    const ctx = getUiContext();
    const projectId = args?.project || ctx.activeProjectId;
    if (args?.name || args?.command || !projectId) return false;
    openActionEditor({ mode: "new", projectId, from: !args?.project && ctx.activeThreadId ? "thread" : "projects" });
    return true;
  },
  // Window-local: only this window opens, without a round trip (the CLI and palette
  // reach every window through UiIntent.ShowView instead).
  "settings.open": () => toggleView("settings"),
  // The Usage page: window-local like settings.open, and like it a toggle here (toggleView).
  "usage.open": () => toggleView("usage"),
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
  // Window-local: this window's own focus history (stores/focusHistory.ts; the CLI's view.back
  // and view.forward reach every window through ShowView).
  "view.back": () => {
    historyCommand(-1);
    return true;
  },
  "view.forward": () => {
    historyCommand(1);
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
  "thread.info": () => {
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
  "file.goto": () => presentFileFinder(),
  // Window-local: the same finder in its Text mode (Search in Files…). The CLI's reaches every window through ShowView.
  "file.goto --text": () => presentTextFinder(),
  // Window-local: cmd+S saves the page in front (stores/fileRequest.ts presentFileSave), file.write
  // without text over what it handed in. The daemon refuses that to every other caller, so an agent cannot
  // save a user's half-typed draft.
  "file.write": () => presentFileSave(),
  // Window-local: the find bar of the thread in the content pane, or a step through its
  // matches (stores/threadFind.ts). The CLI's reach every window through ShowView.
  "thread.find": () => presentThreadFind("open") || true,
  "thread.find.next": () => presentThreadFind("next") || true,
  "thread.find.previous": () => presentThreadFind("previous") || true,
  // Window-local: the find bar of the terminal with the keyboard, or a step through its
  // matches (stores/terminalFind.ts). The CLI's reach every window through ShowView.
  "view.find terminal": () => presentTerminalFind("open") || true,
  "view.find terminal next": () => presentTerminalFind("next") || true,
  "view.find terminal previous": () => presentTerminalFind("previous") || true,
  // Window-local: the find bar of a File tab's page, which is page.find's (stores/pageFind.ts).
  // The CLI's reach every window through ShowView.
  "view.find file": () => presentPageFind("open") || true,
  "view.find file next": () => presentPageFind("next") || true,
  "view.find file previous": () => presentPageFind("previous") || true,
  // Window-local: the page's find bar. They sit in the palette only while such a page is on screen.
  "page.find": () => presentPageFind("open") || true,
  "page.find.next": () => presentPageFind("next") || true,
  "page.find.previous": () => presentPageFind("previous") || true,
  // Window-local: the palette's Find dialog over every thread (stores/threadSearch.ts), from
  // any view, on the agent search `search` names (the sidebar's search row). The CLI's reaches every
  // window through ShowView.
  [SEARCH_TEXT]: (args) => presentSearch(args?.search, args?.query),
  // Window-local: the palette's Go to Thread page (stores/gotoThread.ts), from any view. The
  // CLI's reaches every window through ShowView.
  "thread.goto": (args) => args?.text === "true" ? presentSearch(args.search, args.query) : presentGotoThread(args?.query),
  // Window-local: the palette's Go to Pull Request page (stores/gotoPullRequest.ts), from any
  // view. The CLI's reaches every window through ShowView.
  "pr.goto": () => presentGotoPullRequest(),
  // The app's merge, review, comment and Request a Review dialogs for the pull request in front
  // of the user, which the palette's rows name ("Merge #142 …", "Review #142 …", "Comment on
  // #142 …", "Request a Review on #142 …"); with none, the palette asks for the arguments.
  "pr.merge": () => presentMerge(),
  "pr.review": () => presentReview(),
  "pr.comment": () => presentComment(),
  "pr.request-review": () => presentRequestReview(),
  // Window-local: Merge Pull Request…, Review Pull Request…, Comment on Pull Request… and Request
  // a Review…, the palette's pick of a pull request (stores/prPick.ts), then its dialog. Offered
  // always, after the row in front.
  "pr.merge.pick": () => presentPick(pickToMerge),
  "pr.review.pick": () => presentPick(pickToReview),
  "pr.comment.pick": () => presentPick(pickToComment),
  // The palette's Link #142 to a Thread, for the pull request in front, and Link Pull Request to
  // Thread…, which picks the pull request first: Go to Thread as the pick of the thread to link
  // it to (stores/prLink.ts). With none in front, the palette asks for the arguments.
  "thread.pr.link": () => presentLink(),
  "thread.pr.link.pick": () => presentPick(pickToLink),
  "pr.request-review.pick": () => presentPick(pickToRequestReview),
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

/** Commands the palette presents once its prompts have given what they act on, instead of the call: Edit Action, whose editor needs the action. */
const presentedAfterPrompts: ReadonlySet<string> = new Set(["action.edit"]);

/** The palette's prompts are done: runs the command's presenter with what they gave, if it has that kind. */
export function presentAfterPrompts(name: string, args: Readonly<Record<string, string>>): boolean {
  return presentedAfterPrompts.has(name) && presentCommand(name, args);
}

/** Picked in the palette: runs its presenter instead of the arg prompts, if it has that kind. `args`: what a pick gave (palette/subjectPicks). */
export function presentInPalette(name: string, args?: Readonly<Record<string, string>>): boolean {
  return paletteSupplied.has(name) && presentCommand(name, args);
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
 * and a terminal, where Escape is the program's (vim).
 */
const ESCAPE_OWNER = 'input, textarea, select, [aria-controls]:not([role="tab"]), [data-keys-local], [data-terminal-host]';

/**
 * Whether the Undo toast takes this cmd+z or Escape. Neither while a thread's name field is open:
 * both are the field's. cmd+z: not under a dialog or the palette, but for the dialog its change
 * was made in, while that one is still on top (a Forget in Ember's memory panel); one opened
 * since keeps the key. From the untouched composer a put-away leaves, but not once the user has
 * typed in a field since the toast showed (the field's undo is wanted then). Escape: never under
 * a dialog, which it closes; elsewhere only where nothing else on screen owns it (ESCAPE_LAYER,
 * ESCAPE_OWNER); from a bare prompt or a pane body the toast takes it.
 */
function undoTakes(chord: string, target: Element | null): boolean {
  if (useUiStore.getState().renamingThreadId !== null) return false;
  const modal = topModal();
  if (chord === UNDO_CHORD) {
    const madeIn = undoMadeIn();
    if (modal !== null && modal !== madeIn) return false;
    return !(undoFieldEdited() && (isEditable(target) || target?.closest("[data-terminal-host]")));
  }
  if (modal !== null) return false;
  if (document.querySelector(ESCAPE_LAYER) !== null) return false;
  return !target?.closest(ESCAPE_OWNER);
}

/**
 * Key precedence:
 *  0. While the Undo toast shows (stores/undoToast.ts): cmd+z runs its Undo and
 *     Escape closes it, before everything below, a focused prompt or pane included; but not
 *     under a dialog or the palette, not cmd+z once a field was typed in since the toast
 *     showed, nor Escape where a menu, a field, a card or a terminal has a use for it (see
 *     undoTakes). Otherwise both go on as below.
 *  1. A modal dialog on top (not the palette): only zoom, cmd+k over a page, and the few
 *     commands modalKey lets through run; nothing acts on the window behind it.
 *  2. Global view actions (cmd+k, cmd+b, cmd+1..9, ctrl+cmd+1..9,
 *     zoom) win (cmd+1..9 belong to the project picker while it is open); with the palette
 *     open, only cmd+k and zoom.
 *  3. A focused terminal or a thread prompt's text ([data-chord-yield]) consumes everything
 *     else, except cmd chords bound to commands (see terminalYields), and in a prompt the ctrl
 *     chords that type nothing and the user's own (see promptYieldable). In a terminal its own
 *     commands come first (see terminalCommand).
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
  const inPage = useUiStore.getState().palette.open || isEditable(target) || pageFindAt(target) === null ? undefined : pageCommand(chord);
  if (inPage) {
    e.preventDefault();
    e.stopPropagation();
    startFromKey(e, chord, inPage);
    return;
  }
  // Only the prompt's text yields: a composer button or picker keeps the usual keys
  // (F2 renames).
  const prompt = !shell && isEditable(target) && Boolean(target?.closest("[data-chord-yield]"));
  if (shell || prompt) {
    if (useUiStore.getState().palette.open) return;
    const yielded = (shell ? terminalCommand(chord) : undefined) ?? terminalYields(chord, prompt);
    if (yielded) {
      e.preventDefault();
      e.stopPropagation();
      startFromKey(e, chord, yielded);
    } else if (
      (prompt ? promptYieldable(chord) : terminalYieldable(chord)) &&
      !declaredBy(chord, editorOnly) &&
      // The prompt history picker's own keys (cmd+S cycles its scope) are the prompt's, list or no list.
      !(prompt && pickerAction(e, false) !== null) &&
      (shell || declaredChord(chord) || (useCommandsStore.getState().contextKey === null && !editingChord(chord)))
    ) {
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
      startFromKey(e, chord, yielded);
    }
    return;
  }
  const cmd = commandBindings(useCommandsStore.getState().commands).get(chord);
  if (cmd && chordFires(chord, target)) {
    e.preventDefault();
    e.stopPropagation();
    startFromKey(e, chord, cmd);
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
  // A bare key only where it fires, and only one that a command declares: Escape in a subagent's
  // view right after it opened, before the re-list for the view's context.
  if (/^(cmd|ctrl|alt)\+/.test(chord) || (chordFires(chord, target) && declaredChord(chord))) startWhenListed(e, chord);
}

/**
 * Clicking a worktree and pressing cmd+n at once beats the debounced re-list, as Escape can
 * opening a subagent's view: when the list is for an older context, re-list now and look the
 * chord up again. Nothing happens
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
      if (late && contextKey(getUiContext()) === contextKey(ctx)) startFromKey(e, chord, late);
    });
}

/**
 * Starts the command a key runs. A key the shell replayed from a page (keys/pageKeys.ts) starts it
 * only by the rule that let the chord through, for this command: the command can be another one
 * than the chord had then, as a late lookup on a re-list finds (startWhenListed).
 */
function startFromKey(e: KeyboardEvent, chord: string, c: CommandView): void {
  const page = pageKeyOf(e);
  if (page && !pageKeyMayStart(c, chord, page)) return;
  startCommand(c);
}

/** Installs the global key handler (capture phase, ahead of xterm). */
export function installKeybindings(target: Window = window): () => void {
  target.addEventListener("keydown", handleKeyDown, { capture: true });
  // A field typed in while the Undo toast shows keeps its own cmd+z (undoTakes).
  target.addEventListener("input", noteFieldEdit, { capture: true });
  // The toast draws its chord only where cmd+z reaches it, by the rule that decides the key.
  const unrule = setUndoKeyRule((el) => undoTakes(UNDO_CHORD, el));
  return () => {
    target.removeEventListener("keydown", handleKeyDown, { capture: true });
    target.removeEventListener("input", noteFieldEdit, { capture: true });
    unrule();
  };
}
