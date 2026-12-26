import { useLayoutEffect } from "react";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { settingList } from "@/lib/settingList";
import { useShellPane } from "./paneContext";

// All spaces share the main window. Visible documents never compete for
// slots. A short-lived cache is separate from explicitly active tabs.
export const pageCachePolicy = { capacity: 3, keepMs: 180_000, subscribeMs: 15_000 };

// Plugin names cannot contain a colon. Group artifacts for counts only.
// Each trusted page asks to keep working for itself.
export const artifactOwner = ":artifacts";

interface Page {
  tabId: string;
  paneId: string;
  hidden: boolean;
  owner?: string | undefined;
  onEvict?: () => void;
  /** Pages of a pane whose documents can have each other's target (files/pageDocuments.ts). */
  group?: string | undefined;
}

interface Slot extends Page {
  active: boolean;
  /**
   * It has what the user typed in it, which Code Foundry holds unsaved: it neither expires nor
   * makes room for others, so that its editor comes back as it was, with its undo.
   */
  keep: boolean;
  page: Page;
}

export function createPageCache(policy: typeof pageCachePolicy) {
  const store = createStore<readonly Slot[]>(() => []);
  const timers = new Map<Page, ReturnType<typeof setTimeout>>();
  let limit = 0;
  let paused = new Set<string>();

  /** The warm pages to let go. Of a group only the last one stays: a switch back to it is
   * instant, and the document of the one before it is there for the next file. */
  function displaced(pages: readonly Slot[]) {
    const warm = pages.filter(p => p.hidden && !p.active && !p.keep);
    const last = new Map(warm.map(p => [p.group, p]));
    const spare = warm.filter(p => p.group && last.get(p.group) !== p);
    const rest = warm.filter(p => !spare.includes(p));
    return new Set([...spare, ...rest.slice(0, Math.max(0, rest.length - policy.capacity))]);
  }

  function update(pages: readonly Slot[]) {
    // Preserve admitted dashboards first. A newly hidden tab waits in
    // the ordinary cache and can resume automatically until it expires.
    const eligible = pages.filter(p => p.hidden && p.owner && !paused.has(p.owner));
    const active = new Set([...eligible.filter(p => p.active), ...eligible.filter(p => !p.active)].slice(0, limit));
    const next = pages.map(p => ({ ...p, active: active.has(p) }));
    // Beside a page of its group in view one does not expire: the next file will need it.
    const shown = new Set(next.filter(p => !p.hidden).map(p => p.group));
    const warm = new Set(next.filter(p => p.hidden && !p.active && !p.keep && !(p.group && shown.has(p.group))).map(p => p.page));
    for (const [page, expiry] of timers) {
      if (warm.has(page)) continue;
      clearTimeout(expiry);
      timers.delete(page);
    }
    for (const page of warm) {
      if (!timers.has(page)) timers.set(page, setTimeout(() => { remove(page); }, policy.keepMs));
    }
    store.setState(next, true);
    // All layout effects of a switch must finish before displacement.
    // The incoming tab could have been the least recently used.
    if (displaced(next).size) queueMicrotask(trim);
  }

  function remove(page: Page) {
    const pages = store.getState();
    if (pages.some(p => p.page === page)) update(pages.filter(p => p.page !== page));
  }

  function trim() {
    const pages = store.getState();
    const evict = displaced(pages);
    if (!evict.size) return;
    // Only displacement offers a native view for compatible reuse.
    for (const page of evict) page.onEvict?.();
    update(pages.filter(p => !evict.has(p)));
  }

  function register(page: Page, keep = false) {
    if (!policy.capacity && !page.owner && !keep) return;
    update([...store.getState(), { ...page, page, active: false, keep }]);
    return () => { remove(page); };
  }

  function configure(tabs: number, excluded: Set<string>) {
    limit = Number.isInteger(tabs) ? Math.min(5, Math.max(0, tabs)) : 0;
    paused = excluded;
    update(store.getState());
  }

  function pressure() {
    const pages = store.getState();
    if (pages.some(p => p.hidden && !p.keep)) update(pages.filter(p => !p.hidden || p.keep));
  }
  return { store, register, configure, pressure };
}

const cache = createPageCache(pageCachePolicy);

export function pausedPlugins(value: string | undefined) {
  return new Set(settingList(value));
}

// Keep the same keyed pane when it leaves the current space, folds to a
// rail or another pane takes the full screen. Only opted-in pages follow.
export function useBackgroundPanes(tabs: string | undefined, paused: string | undefined) {
  useLayoutEffect(() => {
    cache.configure(Number(tabs), pausedPlugins(paused));
  }, [tabs, paused]);
  return useStore(cache.store, useShallow(pages => [...new Set(pages.filter(p => p.owner).map(p => p.paneId))]));
}

export function useBackgroundCounts(owner: string) {
  return useStore(cache.store, useShallow(pages => {
    const hidden = pages.filter(p => p.owner === owner && p.hidden);
    const active = hidden.filter(p => p.active).length;
    return { active, waiting: hidden.length - active };
  }));
}

// Registration belongs to the mounted document. Losing the live surface,
// changing providers, a crash or switching to Original removes it. `keep`: Slot's.
export function useCacheablePage(tabId: string, onEvict: (() => void) | undefined, owner?: string, group?: string, keep = false) {
  const pane = useShellPane();
  const paneId = pane?.paneId;
  const hidden = !!pane?.background;
  useLayoutEffect(() => {
    if (!onEvict || !paneId) return;
    const drop = cache.register({ tabId, paneId, hidden, onEvict, owner, group }, keep);
    if (!hidden || !drop) return drop;
    const pressure = () => { cache.pressure(); };
    window.addEventListener("cf-page-pressure", pressure);
    return () => {
      window.removeEventListener("cf-page-pressure", pressure);
      drop();
    };
  }, [tabId, paneId, onEvict, hidden, owner, group, keep]);
  return useStore(cache.store, pages => hidden && owner
    ? pages.find(p => p.tabId === tabId && p.paneId === paneId && p.owner === owner && p.hidden)?.active
    : undefined);
}

export function useRetainedPages(paneId: string, parked = false) {
  return useStore(cache.store, useShallow(pages => pages.filter(p => p.paneId === paneId && (!parked || p.owner)).map(p => p.tabId)));
}
