/**
 * Plugin surfaces on screen: one PageService.Open per visible plugin tab (its
 * state, its page's versions and its toasts) and the actions in flight. A watch is per
 * panel tab (`watchKey`: panel key + tab id). Nothing here is persisted.
 */
import { create } from "zustand";
import { notify, type Notice, type NoticeLevel } from "@/lib/notify";
import { invalidateOnTransportError, isTransportError } from "@/api/endpoint";
import { actOnSurface, isFileNeverShown, isFileNotShown, watchSurface, type PluginPage, type PluginStateView, type SurfacePhaseView, type SurfaceRefView, type SurfaceUpdateView, type ToastLevel } from "@/api/plugin";
import type { UiContextView } from "@/api/command";
import { failed, pageFailure } from "@/api/pageFailure";
import type { PageResult } from "@/pagelib/result";
import { errorMessage, isAbort, runStream } from "@/api/stream";
import { takeViewShared } from "@/components/plugin/sharedPreferences";

export interface SurfaceEntry {
  plugin: string;
  surface: string;
  /** The daemon's instance key ("" until its first state). */
  instance: string;
  /** "connecting" until the stream's first state. */
  phase: SurfacePhaseView | "connecting";
  /** The state in words (a plugin down, failed, not responding). */
  message: string;
  pluginState: PluginStateView;
  /** The page's version (0: none yet). */
  version: number;
  page: PluginPage | null;
  /** Why the stream failed (not available here, the daemon gone); null while it is fine. */
  error: string | null;
  /** The daemon refused it because the user has not shown the File tab's file to it (FileNotShown): the tab offers Show. */
  notShown: boolean;
  /** The daemon refused it a file that pages may never read (FileNeverShown): the tab says so, with nothing to retry. */
  neverShown: boolean;
  /** The stream broke off under a live page, and no page has come since, or one came while the
   * plugin's next run was still opening (`rejoined`) and that run is not live yet. The page stays on
   * screen until the daemon says that the plugin is not there to go on with it. */
  away: boolean;
  /** A page came while away: the run's live state ends away. */
  rejoined: boolean;
  /** The version and binding that the document on screen was opened with. They stay when a new
   * run of the plugin goes on with it. */
  opened: { version: number; preferencesId: string | undefined };
  /** The panel's context, which acts carry (SurfaceAct.context): the watch's, until setActContext. */
  context?: UiContextView;
  /** What the window gave the watch to show (SurfaceRefView.target), such as a File tab's file; "" for none. */
  target?: string;
}

/** The file of the File tab that a surface's page draws, as the window gave it (`file:<path>`); "" for any other page. */
export function ownFileOf(e: Pick<SurfaceEntry, "target"> | undefined): string {
  const target = e?.target ?? "";
  return target.startsWith("file:") ? target.slice("file:".length) : "";
}

export interface PluginSurfacesState {
  watches: Readonly<Record<string, SurfaceEntry>>;
  /** Actions in flight, by watch key then action key. */
  pending: Readonly<Record<string, Readonly<Record<string, symbol>>>>;
}

export const usePluginSurfacesStore = create<PluginSurfacesState>()(() => ({ watches: {}, pending: {} }));

/** A tab's watch key: its panel's key and its id. */
export function watchKeyOf(panelKey: string, tabId: string): string {
  return `${panelKey}\u0000${tabId}`;
}

export function emptyEntry(ref: Pick<SurfaceRefView, "plugin" | "surface">): SurfaceEntry {
  return { plugin: ref.plugin, surface: ref.surface, instance: "", phase: "connecting", message: "", pluginState: "unknown", version: 0, page: null, error: null, notShown: false, neverShown: false, away: false, rejoined: false, opened: { version: 0, preferencesId: undefined } };
}

/**
 * Whether the plugin's view in the layout tab called tabId waits for the user to show its file
 * (SurfaceEntry.notShown), for what opens that file again outside React (stores/fileShows.ts).
 */
export function waitsForShow(tabId: string): boolean {
  const end = `\u0000${tabId}`;
  return Object.entries(usePluginSurfacesStore.getState().watches).some(([key, e]) => e.notShown && key.endsWith(end));
}

/** The file of the File tab called tabId whose page a plugin's view draws (ownFileOf), wherever the tab is; "" for any other tab. */
export function ownFileOfTab(tabId: string): string {
  const end = `\u0000${tabId}`;
  for (const [key, e] of Object.entries(usePluginSurfacesStore.getState().watches)) {
    const file = key.endsWith(end) ? ownFileOf(e) : "";
    if (file !== "") return file;
  }
  return "";
}

/** Whether a document that shows one page can go on with the other: it runs the same files. */
function sameDocument(a: PluginPage, b: PluginPage): boolean {
  const [x, y] = [a.bundle, b.bundle];
  if (a.key !== b.key || a.html !== b.html || !a.packaged !== !b.packaged || !a.preferencesId !== !b.preferencesId || x?.entry !== y?.entry) return false;
  const [files, others] = [x?.assets ?? {}, y?.assets ?? {}];
  if (files === others) return true;
  const names = Object.keys(files);
  return names.length === Object.keys(others).length
    && names.every((name) => files[name]?.mime === others[name]?.mime && files[name]?.data === others[name]?.data);
}

/** An entry with its plugin's next page. The first one after the stream broke off is of another
 * run of the plugin when the daemon restarted. With the same files it goes to the document on
 * screen, which keeps the assets and the package session that it was opened with. Pure. */
function withPage(e: SurfaceEntry, { instance, version, page }: Extract<SurfaceUpdateView, { kind: "view" }>): SurfaceEntry {
  const was = e.page;
  const sameRun = was?.preferencesId === page?.preferencesId;
  const kept = was?.bundle && page?.bundle && (sameRun || e.away) && sameDocument(was, page) ? was.bundle : null;
  return {
    // A view that comes while its new run is still opening keeps the document on screen until the
    // run is live: without that the document went for a moment and came back without its watches.
    ...e, instance: instance || e.instance, version, error: null, notShown: false, neverShown: false, away: e.away && e.phase !== "live", rejoined: e.away && e.phase !== "live",
    page: kept && page?.bundle ? { ...page, bundle: { ...page.bundle, assets: kept.assets, packageSession: kept.packageSession, backgroundOwner: kept.backgroundOwner } } : page,
    opened: { version: kept ? e.opened.version : version, preferencesId: was && (sameRun || kept) ? e.opened.preferencesId : page?.preferencesId },
  };
}

/** An entry whose stream broke off or was refused (`message`), and whether that was for a file not shown. Pure. */
function withoutStream(e: SurfaceEntry, message: string, refused: boolean, notShown = false, neverShown = false): SurfaceEntry {
  return { ...e, error: message, notShown, neverShown, away: !refused && (e.away || (e.phase === "live" && e.error === null && e.page !== null)), rejoined: false };
}

/** What a surface is on its way through when its plugin starts with the daemon. */
function starting(u: Extract<SurfaceUpdateView, { kind: "state" }>): boolean {
  return u.phase === "live" || u.phase === "opening" || (u.phase === "plugin-down" && u.pluginState === "starting");
}

/** An entry after one update (toasts are side effects: see startSurfaceWatch). Pure. */
export function applySurfaceUpdate(e: SurfaceEntry, u: SurfaceUpdateView): SurfaceEntry {
  switch (u.kind) {
    case "state": {
      // The target is another instance now, as a file is when its project is removed: what the
      // old one drew is not a page of it.
      const moved = e.instance !== "" && u.instance !== "" && u.instance !== e.instance;
      return { ...e, ...(moved && { version: 0, page: null }), instance: u.instance || e.instance, phase: u.phase, message: u.message, pluginState: u.pluginState, error: null, notShown: false, neverShown: false, away: e.away && !moved && starting(u) && !(e.rejoined && u.phase === "live"), rejoined: e.rejoined && !moved && starting(u) && u.phase !== "live" };
    }
    case "view":
      return withPage(e, u);
    case "toast":
      return e;
  }
}

function setEntry(watchKey: string, f: (e: SurfaceEntry) => SurfaceEntry): void {
  usePluginSurfacesStore.setState((s) => {
    const e = s.watches[watchKey];
    if (!e) return s;
    const next = f(e);
    return next === e ? s : { watches: { ...s.watches, [watchKey]: next } };
  });
}

/** A plugin toast's level as the app's: attention is a warning. */
const toastNoticeLevels: Record<ToastLevel, NoticeLevel> = { success: "success", info: "info", attention: "warning", error: "error" };

/** A plugin's toast as the app's: its text is the title, its description (if any) goes under it. Pure. */
export function pluginToastNotice(u: Extract<SurfaceUpdateView, { kind: "toast" }>): Notice {
  return { level: toastNoticeLevels[u.level], title: u.text, ...(u.description ? { description: u.description } : {}) };
}

function onUpdate(watchKey: string, u: SurfaceUpdateView): void {
  if (u.kind === "toast") {
    notify(pluginToastNotice(u));
    return;
  }
  // What the pages of its surface share, for every page of it, as Store would answer it now.
  if (u.kind === "view" && u.page?.preferences) takeViewShared(u.instance || usePluginSurfacesStore.getState().watches[watchKey]?.instance || "", u.page.preferences);
  setEntry(watchKey, (e) => applySurfaceUpdate(e, u));
}

/**
 * Holds a surface open while its tab shows: PageService.Open with reconnects (a daemon or
 * plugin restart reopens it; an open page stays while it does). Returns the stop function,
 * which forgets the watch.
 */
export function startSurfaceWatch(watchKey: string, ref: SurfaceRefView): () => void {
  usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [watchKey]: { ...(s.watches[watchKey] ?? emptyEntry(ref)), context: ref.context, target: ref.target ?? "" } } }));
  const stop = runStream<SurfaceUpdateView>({
    open: (signal) => watchSurface(ref, signal),
    onEvent: (u) => {
      onUpdate(watchKey, u);
    },
    onStatus: (status) => {
      // It ended without an error, which onError would have told.
      if (status === "retrying") setEntry(watchKey, (e) => (e.error === null ? withoutStream(e, "the surface's stream ended", false) : e));
    },
    onError: (err) => {
      invalidateOnTransportError(err);
      setEntry(watchKey, (e) => withoutStream(e, errorMessage(err), !isTransportError(err) && !isAbort(err), isFileNotShown(err), isFileNeverShown(err)));
    },
  });
  return () => {
    stop();
    usePluginSurfacesStore.setState((s) => {
      if (!(watchKey in s.watches) && !(watchKey in s.pending)) return s;
      const { [watchKey]: _w, ...watches } = s.watches;
      const { [watchKey]: _p, ...pending } = s.pending;
      return { watches, pending };
    });
  };
}

/** What a watch's acts say is selected from now on, for a watch that outlives a selection. */
export function setActContext(watchKey: string, context: UiContextView): void {
  setEntry(watchKey, (e) => ({ ...e, context }));
}

// Reopening a tab can reuse both keys while its old request is still in
// flight. Only the request that owns the pending slot may settle it.
function beginPending(watchKey: string, key: string) {
  const token = Symbol();
  usePluginSurfacesStore.setState((s) => ({
    pending: { ...s.pending, [watchKey]: { ...s.pending[watchKey], [key]: token } },
  }));
  return {
    current: () => usePluginSurfacesStore.getState().pending[watchKey]?.[key] === token,
    finish() {
      usePluginSurfacesStore.setState((s) => {
        const cur = s.pending[watchKey];
        if (cur?.[key] !== token) return s;
        const { [key]: _was, ...rest } = cur;
        return { pending: { ...s.pending, [watchKey]: rest } };
      });
    },
  };
}

/**
 * Runs an action (by key) of the page version on screen in the plugin. Pending
 * from now until the plugin answers, with a refusal as its reason. Whoever ran it shows that.
 */
export async function runPageAction(watchKey: string, key: string): Promise<PageResult<null>> {
  const e = usePluginSurfacesStore.getState().watches[watchKey];
  if (!e?.instance || e.version === 0) return failed("unavailable", "the plugin has just changed: call again");
  const pending = beginPending(watchKey, key);
  try {
    await actOnSurface({
      plugin: e.plugin,
      surface: e.surface,
      instance: e.instance,
      version: e.version,
      action: key,
      ...(e.context ? { context: e.context } : {}),
    });
    return { ok: true, data: null };
  } catch (err) {
    invalidateOnTransportError(err);
    return pageFailure(err);
  } finally {
    pending.finish();
  }
}

/** A watch's entry fields, narrowly. */
export function useSurfaceEntry<T>(watchKey: string, pick: (e: SurfaceEntry | undefined) => T): T {
  return usePluginSurfacesStore((s) => pick(s.watches[watchKey]));
}
