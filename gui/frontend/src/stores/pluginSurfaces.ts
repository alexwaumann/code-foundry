/**
 * Plugin surfaces on screen: one PluginService.WatchSurface per visible plugin tab (its
 * state, its page's versions and its toasts) and the actions in flight. A watch is per
 * panel tab (`watchKey`: panel key + tab id). Nothing here is persisted.
 */
import { create } from "zustand";
import { notify, type Notice, type NoticeLevel } from "@/lib/notify";
import { invalidateOnTransportError } from "@/api/endpoint";
import { actOnSurface, watchSurface, type PluginPage, type PluginStateView, type SurfacePhaseView, type SurfaceRefView, type SurfaceUpdateView, type ToastLevel } from "@/api/plugin";
import type { UiContextView } from "@/api/command";
import { errorMessage, runStream } from "@/api/stream";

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
  /** The panel's context, which acts carry (SurfaceAct.context): the watch's, until setActContext. */
  context?: UiContextView;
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
  return { plugin: ref.plugin, surface: ref.surface, instance: "", phase: "connecting", message: "", pluginState: "unknown", version: 0, page: null, error: null };
}

/** An entry after one update (toasts are side effects: see startSurfaceWatch). Pure. */
export function applySurfaceUpdate(e: SurfaceEntry, u: SurfaceUpdateView): SurfaceEntry {
  switch (u.kind) {
    case "state": {
      // The target is another instance now, as a file is when its project is removed: what the
      // old one drew is not a page of it.
      const moved = e.instance !== "" && u.instance !== "" && u.instance !== e.instance;
      return { ...e, ...(moved && { version: 0, page: null }), instance: u.instance || e.instance, phase: u.phase, message: u.message, pluginState: u.pluginState, error: null };
    }
    case "view":
      return { ...e, instance: u.instance || e.instance, version: u.version, page: u.page, error: null };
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
  setEntry(watchKey, (e) => applySurfaceUpdate(e, u));
}

/**
 * Holds a surface open while its tab shows: WatchSurface with reconnects (a daemon or
 * plugin restart reopens it; the cached page paints first). Returns the stop function,
 * which forgets the watch.
 */
export function startSurfaceWatch(watchKey: string, ref: SurfaceRefView): () => void {
  usePluginSurfacesStore.setState((s) => ({ watches: { ...s.watches, [watchKey]: { ...(s.watches[watchKey] ?? emptyEntry(ref)), context: ref.context } } }));
  const stop = runStream<SurfaceUpdateView>({
    open: (signal) => watchSurface(ref, signal),
    onEvent: (u) => {
      onUpdate(watchKey, u);
    },
    onStatus: (status, err) => {
      if (status === "retrying" || status === "stopped") setEntry(watchKey, (e) => ({ ...e, error: err ?? "the surface's stream ended" }));
    },
    onError: invalidateOnTransportError,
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
 * from now until the plugin answers; its refusal is toasted. Resolves whether it took it.
 */
export async function runPageAction(watchKey: string, key: string): Promise<boolean> {
  const e = usePluginSurfacesStore.getState().watches[watchKey];
  if (!e?.instance || e.version === 0) return false;
  const pending = beginPending(watchKey, key);
  try {
    await actOnSurface({
      instance: e.instance,
      version: e.version,
      action: key,
      ...(e.context ? { context: e.context } : {}),
    });
    return pending.current();
  } catch (err) {
    invalidateOnTransportError(err);
    if (!pending.current()) return false;
    notify({ level: "error", title: "The plugin did not take that", description: errorMessage(err) });
    return false;
  } finally {
    pending.finish();
  }
}

/** A watch's entry fields, narrowly. */
export function useSurfaceEntry<T>(watchKey: string, pick: (e: SurfaceEntry | undefined) => T): T {
  return usePluginSurfacesStore((s) => pick(s.watches[watchKey]));
}
