import { create } from "zustand";
import { persist } from "zustand/middleware";
import type { UiContextView } from "@/api/command";
import { sidebarToggleEnd } from "@/components/window/titleBand";
import { noteFocusRequest } from "@/lib/focusMoves";
import { keyboardAt } from "@/shell/keyboardAt";
import { bool, finite, persistedRecord } from "./persisted";
import { clearRenameDraft, renameDraftOf } from "./renameDraft";

/**
 * What the window shows: the focused tab's selection (stores/selectionBridge.ts writes it, and
 * select() opens or focuses a selection's tab). Derived into the UiContext sent with List/Invoke.
 * A terminal is never selected: it is a tab of its own.
 */
export type Selection =
  | { kind: "none" }
  | { kind: "thread"; id: string }
  /**
   * The new-thread composer (picked in the project picker): for a project, or with
   * workspaceId for a workspace, projectId then being a member's (for the command context),
   * or with noProject for a thread without a project (projectId ""), or with likeThreadId
   * for "New thread on this branch" (that thread's set; projectId its primary).
   */
  | { kind: "compose"; projectId: string; workspaceId?: string; noProject?: boolean; likeThreadId?: string }
  /**
   * A top-level page that is not a sidebar row (the Pull Requests page, "prs"). The Projects pages
   * (`name` "projects") are the index without an id, a project's page with `projectId`,
   * a workspace's page with `workspaceId`: the space's Projects tab shows it (stores/selectionBridge.ts).
   */
  | { kind: "view"; name: string; projectId?: string; workspaceId?: string };

/** The Projects index (every project and workspace as a row). */
export const PROJECTS_INDEX: Extract<Selection, { kind: "view" }> = { kind: "view", name: "projects" };

/** A project's page on the Projects view. */
export function projectPage(projectId: string): Extract<Selection, { kind: "view" }> {
  return { kind: "view", name: "projects", projectId };
}

/** A workspace's page on the Projects view. */
export function workspacePage(workspaceId: string): Extract<Selection, { kind: "view" }> {
  return { kind: "view", name: "projects", workspaceId };
}

/** The selection is one of the Projects pages: the index, a project's or a workspace's. */
export function isProjectsView(sel: Selection): sel is Extract<Selection, { kind: "view" }> {
  return sel.kind === "view" && sel.name === "projects";
}

/** Top-level page names (UiIntent.ShowView); unknown names are ignored. */
export const viewNames: readonly string[] = ["pullrequests", "projects", "ember"];

/**
 * The window's home: the new-thread composer on No project (the project picker closed).
 * What the window selects when it loads and when its selection goes away (an archived,
 * snoozed or removed thread, a composer cancelled with nothing typed); `none` renders it
 * too (App.tsx). Selections are not persisted.
 */
export const HOME: Extract<Selection, { kind: "compose" }> = { kind: "compose", projectId: "", noProject: true };

/** Which region has keyboard focus; the palette returns focus to it on close. */
export type FocusRegion = "sidebar" | "content" | "palette";

/**
 * What the palette dialog shows: the command list (and arg prompts), the project picker,
 * the member picker of "Run in…" (for `palette.threadId`), the previous prompts
 * (composer.history; components/palette/PromptsPicker.tsx), or the file finder over
 * `palette.threadId` (file.goto; components/palette/FileFinder.tsx; its Text mode,
 * `palette.fileMode`, is file.goto --text), the Find dialog over every thread (thread.goto --text;
 * components/search/SearchDialog.tsx), Go to Thread (thread.goto; components/palette/GotoThread.tsx),
 * or Go to Pull Request (pr.goto, or a number typed in the command list;
 * components/palette/GotoPullRequest.tsx).
 */
export type PalettePage = "commands" | "projects" | "runin" | "prompts" | "files" | "search" | "threads" | "pullrequests" | "picker";

/** The file finder's modes: file names (Go to File, cmd+P) or their text (Search in Files, cmd+shift+P). */
export type FileFinderMode = "files" | "text";

/**
 * The sidebar's width bounds (its resize handle). The minimum lines the sidebar's right edge up with
 * the top bar's sidebar toggle (components/window/titleBand.ts sidebarToggleEnd: 240 at 100% zoom).
 * The stored width is in layout px; at another zoom the gutter of the traffic lights changes, so a
 * sidebar at its minimum follows the toggle (sidebarWidthAt).
 */
export const SIDEBAR_MIN = sidebarToggleEnd(100);
export const SIDEBAR_MAX = 520;
/** The initial width, and what double-clicking the resize handle restores: the minimum. */
export const SIDEBAR_DEFAULT = SIDEBAR_MIN;

/**
 * The sidebar's drawn width for a stored width at a page zoom: a width at the minimum (or below,
 * from an older build) follows the toggle's right edge at that zoom; a wider one is kept, and
 * never drawn narrower than the toggle's edge.
 */
export function sidebarWidthAt(stored: number, zoom: number): number {
  const min = sidebarToggleEnd(zoom);
  return stored <= SIDEBAR_MIN ? min : Math.max(stored, min);
}
export const FONT_MIN = 9;
export const FONT_MAX = 28;
export const FONT_DEFAULT = 13;
/**
 * Page zoom steps in percent (cmd+= / cmd+-), the browser ladder from 90%. The zoom scales the
 * whole window: CSS `zoom` on <html> (lib/zoom.ts), and the terminal font with it.
 */
export const ZOOM_LEVELS: readonly number[] = [90, 100, 110, 125, 150, 175, 200];
export const ZOOM_DEFAULT = 100;
export const ZOOM_MIN = ZOOM_LEVELS[0] ?? 90;
export const ZOOM_MAX = ZOOM_LEVELS[ZOOM_LEVELS.length - 1] ?? 200;

/** The ladder step after `zoom` in the given direction; the end of the ladder repeats. */
export function nextZoom(zoom: number, direction: 1 | -1): number {
  if (direction === 1) return ZOOM_LEVELS.find((z) => z > zoom) ?? ZOOM_MAX;
  for (let i = ZOOM_LEVELS.length - 1; i >= 0; i--) {
    const z = ZOOM_LEVELS[i];
    if (z !== undefined && z < zoom) return z;
  }
  return ZOOM_MIN;
}

interface UiState {
  selection: Selection;
  focus: FocusRegion;
  /**
   * Incremented to ask the selected thread's prompt to take focus (its composer,
   * components/thread/ThreadComposer.tsx): a thread picked from the sidebar, a palette
   * jump, a focusThread intent.
   */
  promptFocusSeq: number;
  /** Incremented to ask the sidebar list to take focus. */
  sidebarFocusSeq: number;
  /**
   * Incremented to ask the focused pane's tab to take focus: a thread's prompt (ThreadComposer),
   * else the surface's own focus root (shell/paneContext.ts).
   */
  contentFocusSeq: number;
  /** Row key the sidebar keyboard cursor is on. */
  cursorKey: string | null;
  /**
   * `context`: the command context the palette lists and invokes in, instead of the
   * selection's (a Projects page row's action on its own project).
   */
  palette: {
    open: boolean;
    query: string;
    commandName: string | null;
    page: PalettePage;
    returnTo: FocusRegion;
    threadId?: string;
    context?: UiContextView;
    fileMode?: FileFinderMode;
    /** Go to Pull Request reached by typing a number in the command list: its field shows the page's chip and Backspace on it empty goes back. */
    fromCommands?: boolean;
  };
  /** Incremented to ask the composer to take focus. */
  composerFocusSeq: number;
  /** Thread whose sidebar row is in inline-rename mode. */
  renamingThreadId: string | null;

  // Persisted settings.
  /**
   * The sidebar shows its full list; false: the collapsed icon rail (components/sidebar/rail). Saved
   * before the rail as `sidebarVisible`, which merge still reads.
   */
  sidebarExpanded: boolean;
  sidebarWidth: number;
  /** Terminal font size in px before zoom (appearance.font_size). */
  fontSize: number;
  /** Page zoom in percent (appearance.zoom). */
  zoom: number;
  /** The Usage page's range control. */
  usageRange: UsageRange;
  /** The sidebar's Working section is collapsed (its threads hidden; the header counts them). */
  workingCollapsed: boolean;
  /** The sidebar's Archived section is collapsed (its threads hidden; the header counts them). Collapsed by default. */
  archivedCollapsed: boolean;
  /** The sidebar's Snoozed section is collapsed (its threads hidden; the header counts them). Collapsed by default. */
  snoozedCollapsed: boolean;

  /** Selects; `focusPrompt` also asks a thread's prompt to take focus (promptFocusSeq). */
  select: (sel: Selection, opts?: SelectOptions) => void;
  setFocus: (f: FocusRegion) => void;
  focusSidebar: () => void;
  setCursor: (key: string | null) => void;
  openPalette: (query?: string, commandName?: string | null, context?: UiContextView) => void;
  /** Opens the palette on the project picker (thread.new's presenter). */
  openProjectPicker: (returnTo?: FocusRegion) => void;
  /** Opens the palette on the "Run in…" member picker for a thread (thread.move's presenter). */
  openRunInPicker: (threadId: string, returnTo?: FocusRegion) => void;
  /** Opens the palette on the previous prompts (composer.history's presenter without a focused composer). */
  openPromptsPalette: () => void;
  /** Opens the palette on the file finder over a thread, in a mode (file.goto's presenters). */
  openFilesPalette: (threadId: string, mode?: FileFinderMode, query?: string) => void;
  /** Switches the open file finder's mode (Tab, its Files / Text switch). */
  setFileFinderMode: (mode: FileFinderMode) => void;
  /** Opens the palette on the Find dialog over every thread (thread.goto --text's presenter). */
  openSearchPalette: (query?: string) => void;
  /** Opens the palette on Go to Thread (thread.goto's presenter), its field starting with `query`. */
  openThreadsPalette: (query?: string) => void;
  /** Opens the palette on Go to Pull Request (pr.goto's presenter). */
  openPullRequestsPalette: () => void;
  /** Opens the palette on a plugin's pick (picker.show), whose rows stores/gotoPick holds. */
  openPickerPalette: () => void;
  /**
   * The open command list becomes Go to Pull Request with `query` (its first characters: a
   * number, or "#"); the context it was opened with is kept for the way back (backToCommands).
   */
  jumpToPullRequests: (query: string) => void;
  /** Go to Pull Request reached from the command list goes back to it, empty. */
  backToCommands: () => void;
  /**
   * Closes the palette. The keyboard goes back to the region it came from (a thread's prompt for
   * the content), where a command run from the palette may have moved that target first.
   * `restore` (Escape, the backdrop, the file finder's pick): back to the very element that had
   * it, a diff, a terminal tab or the quick terminal included (takePaletteRestore).
   */
  closePalette: (restore?: boolean) => void;
  focusComposer: () => void;
  setRenaming: (threadId: string | null) => void;
  /** Switches the sidebar between its full list and the icon rail. */
  toggleSidebar: () => void;
  setSidebarWidth: (w: number) => void;
  focusContent: () => void;
  setFontSize: (n: number) => void;
  setZoom: (percent: number) => void;
  setUsageRange: (days: UsageRange) => void;
  toggleWorkingCollapsed: () => void;
  toggleArchivedCollapsed: () => void;
  toggleSnoozedCollapsed: () => void;
}

/** The Usage page's ranges in days (UTC days, today inclusive); 30 by default. */
export const USAGE_RANGES = [1, 7, 30, 90] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];
export const USAGE_RANGE_DEFAULT: UsageRange = 30;

function isUsageRange(n: unknown): n is UsageRange {
  return USAGE_RANGES.some((r) => r === n);
}

export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

/**
 * Starts a rename where the thread's row is drawn (stores/sidebarRename.ts revealAndRename, which
 * the selection bridge installs: it reads the sidebar's rows, which this store cannot import).
 */
export type RenameRoute = (threadId: string) => void;

let renameRoute: RenameRoute | null = null;

/** Installs (or with null removes) the route renameInSidebar goes through. */
export function setRenameRoute(route: RenameRoute | null): void {
  renameRoute = route;
}

/**
 * Inline rename of a thread's sidebar row: the rename field lives in the expanded list's row, so
 * the rail gives way to it first. Through the installed route (the window shell's) the row's
 * section opens too, and a thread with no row gets the palette's name prompt.
 */
export function renameInSidebar(threadId: string): void {
  if (renameRoute) {
    renameRoute(threadId);
    return;
  }
  const ui = useUiStore.getState();
  if (!ui.sidebarExpanded) ui.toggleSidebar();
  ui.setRenaming(threadId);
}

export function sameSelection(a: Selection, b: Selection): boolean {
  if (a.kind !== b.kind) return false;
  switch (a.kind) {
    case "none":
      return true;
    case "thread":
      return a.id === (b as typeof a).id;
    case "compose":
      return a.projectId === (b as typeof a).projectId && a.workspaceId === (b as typeof a).workspaceId && Boolean(a.noProject) === Boolean((b as typeof a).noProject) && a.likeThreadId === (b as typeof a).likeThreadId;
    case "view":
      return a.name === (b as typeof a).name && (a.projectId ?? "") === ((b as typeof a).projectId ?? "") && (a.workspaceId ?? "") === ((b as typeof a).workspaceId ?? "");
  }
}

/**
 * How a selection is asked for. A thread sent from a compose tab takes that tab's place through
 * the send itself (thread.new --compose, stores/compose.ts sendDraft), never through a selection.
 */
export interface SelectOptions {
  focusPrompt?: boolean;
  /**
   * A thread opens as its space's preview tab (thread.open --preview): the user's click on an
   * archived, snoozed or child thread (stores/openThread.ts). The daemon honours it only for one
   * of those.
   */
  preview?: boolean;
  /**
   * The thread the click is in (thread.open --from): when it created the thread, the daemon opens
   * it beside that thread's pane under layout.threads_open_as panes.
   */
  from?: string;
}

/**
 * Takes a select() instead of the store: with the window shell on, the selection bridge
 * (stores/selectionBridge.ts) opens or focuses the selection's tab, and the selection follows
 * the focused tab (mirrorSelection). Answers false to leave the selection to the store.
 */
export type SelectRoute = (sel: Selection, opts: SelectOptions) => boolean;

let selectRoute: SelectRoute | null = null;

/** The element that had the keyboard when the palette opened; null while it is closed or had none. */
let paletteReturn: HTMLElement | null = null;
/** The element a closed palette hands the keyboard back to, until the palette takes it (takePaletteRestore). */
let pendingRestore: HTMLElement | null = null;

/**
 * What the palette had to hand back when it last closed without handing it (a pick): the
 * element and the region. A page that a picked command's presenter reopens the palette on
 * (Search Threads, Go to Thread picked in the list) opens while the keyboard is still in the
 * closing list's own field; that opening takes these, so Escape on the page hands the
 * keyboard to what had it before the list.
 */
let lastReturn: { el: HTMLElement | null; to: FocusRegion } | null = null;

/** Whether the keyboard is still inside the palette's dialog (it is closing, or just closed). */
function inPalette(): boolean {
  const el = typeof document === "undefined" ? null : document.activeElement;
  return el instanceof Element && el.closest('[data-region="palette"]') !== null;
}

/** As the palette opens (not when it switches page): where the keyboard was. */
function noteReturn(open: boolean): void {
  if (open) return;
  if (lastReturn && inPalette()) {
    paletteReturn = lastReturn.el;
    return;
  }
  // A key pressed in a page: the page's place (shell/keyboardAt.ts).
  const el = typeof document === "undefined" ? null : keyboardAt();
  paletteReturn = el instanceof HTMLElement && el !== document.body ? el : null;
}

/**
 * Where the user's keyboard is: the focused element, or while the palette is open the one that
 * had it when it opened (the command context reads it: stores/context.ts).
 */
export function keyboardElement(): Element | null {
  if (useUiStore.getState().palette.open) return paletteReturn;
  return typeof document === "undefined" ? null : document.activeElement;
}

/** The region an opening palette hands the keyboard back to: the open palette's, a reopening's (lastReturn), else the focused one. */
function returnRegion(s: UiState): FocusRegion {
  if (s.palette.open) return s.palette.returnTo;
  return lastReturn && inPalette() ? lastReturn.to : s.focus;
}

/** The element closePalette(true) hands the keyboard back to, once (the palette's close takes it). */
export function takePaletteRestore(): HTMLElement | null {
  const el = pendingRestore;
  pendingRestore = null;
  return el?.isConnected ? el : null;
}

/** Installs (or with null removes) the route select() goes through first. */
export function setSelectRoute(route: SelectRoute | null): void {
  selectRoute = route;
}

/**
 * Sets the selection without the route: the selection bridge mirrors the focused tab with it.
 */
export function mirrorSelection(sel: Selection, opts: { focusPrompt?: boolean } = {}): void {
  useUiStore.setState((s) => selectionUpdate(s, sel, { focusPrompt: opts.focusPrompt }));
}

/** The state a selection change sets. */
function selectionUpdate(s: UiState, sel: Selection, opts: { focusPrompt?: boolean }): Partial<UiState> {
  return {
    selection: sameSelection(s.selection, sel) ? s.selection : sel,
    promptFocusSeq: opts.focusPrompt && sel.kind === "thread" ? s.promptFocusSeq + 1 : s.promptFocusSeq,
  };
}

export const useUiStore = create<UiState>()(
  persist(
    (set, get) => ({
      selection: HOME,
      focus: "content",
      promptFocusSeq: 0,
      sidebarFocusSeq: 0,
      contentFocusSeq: 0,
      cursorKey: null,
      palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" },
      composerFocusSeq: 0,
      renamingThreadId: null,
      sidebarExpanded: true,
      sidebarWidth: SIDEBAR_DEFAULT,
      fontSize: FONT_DEFAULT,
      zoom: ZOOM_DEFAULT,
      usageRange: USAGE_RANGE_DEFAULT,
      workingCollapsed: false,
      archivedCollapsed: true,
      snoozedCollapsed: true,

      select: (sel, opts) => {
        if (selectRoute?.(sel, opts ?? {})) return;
        set((s) => selectionUpdate(s, sel, { focusPrompt: opts?.focusPrompt }));
      },
      setRenaming: (renamingThreadId) => {
        // The held text is this rename's only (stores/renameDraft.ts).
        if (renamingThreadId === null || renameDraftOf(renamingThreadId) === null) clearRenameDraft();
        set({ renamingThreadId });
      },
      setFocus: (focus) => {
        set({ focus });
      },
      focusSidebar: () => {
        set((s) => ({ sidebarExpanded: true, sidebarFocusSeq: s.sidebarFocusSeq + 1 }));
      },
      setCursor: (cursorKey) => {
        set({ cursorKey });
      },
      openPalette: (query = "", commandName = null, context) => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query, commandName, page: "commands", returnTo: returnRegion(s), ...(context ? { context } : {}) } }));
      },
      openProjectPicker: (returnTo) => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query: "", commandName: null, page: "projects", returnTo: returnTo ?? returnRegion(s) } }));
      },
      openRunInPicker: (threadId, returnTo) => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query: "", commandName: null, page: "runin", threadId, returnTo: returnTo ?? returnRegion(s) } }));
      },
      openPromptsPalette: () => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query: "", commandName: null, page: "prompts", returnTo: returnRegion(s) } }));
      },
      openFilesPalette: (threadId, mode = "files", query = "") => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query, commandName: null, page: "files", threadId, fileMode: mode, returnTo: returnRegion(s) } }));
      },
      setFileFinderMode: (mode) => {
        set((s) => (s.palette.page === "files" && s.palette.fileMode !== mode ? { palette: { ...s.palette, fileMode: mode } } : s));
      },
      openSearchPalette: (query = "") => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query, commandName: null, page: "search", returnTo: returnRegion(s) } }));
      },
      openThreadsPalette: (query = "") => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query, commandName: null, page: "threads", returnTo: returnRegion(s) } }));
      },
      openPullRequestsPalette: () => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query: "", commandName: null, page: "pullrequests", returnTo: returnRegion(s) } }));
      },
      openPickerPalette: () => {
        noteReturn(get().palette.open);
        set((s) => ({ palette: { open: true, query: "", commandName: null, page: "picker", returnTo: returnRegion(s) } }));
      },
      jumpToPullRequests: (query) => {
        set((s) =>
          s.palette.open && s.palette.page === "commands"
            ? { palette: { open: true, query, commandName: null, page: "pullrequests", returnTo: s.palette.returnTo, fromCommands: true, ...(s.palette.context ? { context: s.palette.context } : {}) } }
            : s,
        );
      },
      backToCommands: () => {
        set((s) =>
          s.palette.open && s.palette.page === "pullrequests" && s.palette.fromCommands
            ? { palette: { open: true, query: "", commandName: null, page: "commands", returnTo: s.palette.returnTo, ...(s.palette.context ? { context: s.palette.context } : {}) } }
            : s,
        );
      },
      focusComposer: () => {
        set((s) => ({ composerFocusSeq: s.composerFocusSeq + 1 }));
      },
      closePalette: (restore = false) => {
        // Hand focus back to where it was before the palette opened. A command run from
        // the palette may move that target first.
        const back = paletteReturn;
        paletteReturn = null;
        pendingRestore = restore && back?.isConnected ? back : null;
        lastReturn = !restore && get().palette.open ? { el: back, to: get().palette.returnTo } : null;
        const exact = pendingRestore !== null;
        set((s) => {
          const to = s.palette.returnTo;
          return {
            palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" },
            sidebarFocusSeq: to === "sidebar" && !exact ? s.sidebarFocusSeq + 1 : s.sidebarFocusSeq,
            contentFocusSeq: to === "content" && !exact ? s.contentFocusSeq + 1 : s.contentFocusSeq,
          };
        });
      },
      toggleSidebar: () => {
        set((s) => ({ sidebarExpanded: !s.sidebarExpanded }));
      },
      setSidebarWidth: (w) => {
        set({ sidebarWidth: clamp(Math.round(w), SIDEBAR_MIN, SIDEBAR_MAX) });
      },
      focusContent: () => {
        set((s) => ({ contentFocusSeq: s.contentFocusSeq + 1 }));
      },
      setFontSize: (n) => {
        set({ fontSize: clamp(Math.round(n), FONT_MIN, FONT_MAX) });
      },
      setZoom: (percent) => {
        set({ zoom: clamp(Math.round(percent), ZOOM_MIN, ZOOM_MAX) });
      },
      setUsageRange: (usageRange) => {
        set({ usageRange });
      },
      toggleWorkingCollapsed: () => {
        set((s) => ({ workingCollapsed: !s.workingCollapsed }));
      },
      toggleArchivedCollapsed: () => {
        set((s) => ({ archivedCollapsed: !s.archivedCollapsed }));
      },
      toggleSnoozedCollapsed: () => {
        set((s) => ({ snoozedCollapsed: !s.snoozedCollapsed }));
      },
    }),
    {
      name: "code-foundry.ui",
      // 2: the global panelWidth moved to per-panel widths in the panel store; drop it.
      // 3: the sidebar is a flat thread list (no collapsible projects or worktrees); drop collapsed.
      // The Projects index has no collapsible projects and the workspace page no collapsible
      // card: collapsedProjects and collapsedWorkspaces are ignored (merge).
      // 4: the default sidebar width fell from 280 (it is SIDEBAR_DEFAULT now); drop the saved
      // width once so every window starts at the default, and keep widths dragged after that.
      version: 4,
      migrate: (persisted, version) => {
        const { panelWidth: _old, collapsed: _gone, ...rest } = persistedRecord(persisted);
        if (version < 4) delete rest.sidebarWidth;
        return rest as Partial<UiState> as UiState;
      },
      // Only the persisted fields, each checked (stores/persisted.ts): a store another build
      // wrote, or a hand edit, never puts a wrong-typed value in the window's state. Numbers
      // are clamped: a saved width outside [SIDEBAR_MIN, SIDEBAR_MAX] (e.g. 220, saved before
      // the minimum rose to 260) renders and drags from a valid width. A width saved earlier that
      // is at least the minimum (the old default 260 too) is kept.
      merge: (persisted, current) => {
        const p = persistedRecord(persisted);
        const num = (v: unknown, lo: number, hi: number, fallback: number): number => {
          const n = finite(v);
          return n === undefined ? fallback : clamp(Math.round(n), lo, hi);
        };
        return {
          ...current,
          // A store written before the rail names it sidebarVisible (false: hidden, now the rail).
          sidebarExpanded: bool(p.sidebarExpanded, bool(p.sidebarVisible, current.sidebarExpanded)),
          sidebarWidth: num(p.sidebarWidth, SIDEBAR_MIN, SIDEBAR_MAX, current.sidebarWidth),
          fontSize: num(p.fontSize, FONT_MIN, FONT_MAX, current.fontSize),
          zoom: num(p.zoom, ZOOM_MIN, ZOOM_MAX, current.zoom),
          usageRange: isUsageRange(p.usageRange) ? p.usageRange : current.usageRange,
          workingCollapsed: bool(p.workingCollapsed, current.workingCollapsed),
          archivedCollapsed: bool(p.archivedCollapsed, current.archivedCollapsed),
          snoozedCollapsed: bool(p.snoozedCollapsed, current.snoozedCollapsed),
        };
      },
      partialize: (s) => ({
        sidebarExpanded: s.sidebarExpanded,
        sidebarWidth: s.sidebarWidth,
        fontSize: s.fontSize,
        zoom: s.zoom,
        usageRange: s.usageRange,
        workingCollapsed: s.workingCollapsed,
        archivedCollapsed: s.archivedCollapsed,
        snoozedCollapsed: s.snoozedCollapsed,
      }),
    },
  ),
);

// A focus request is marked as it is made, so a surface that serves it later can tell whether
// the user moved the keyboard in between (lib/focusMoves.ts).
useUiStore.subscribe((s, prev) => {
  if (s.promptFocusSeq !== prev.promptFocusSeq || s.contentFocusSeq !== prev.contentFocusSeq) noteFocusRequest();
});
