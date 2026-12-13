import { useLayoutEffect } from "react";
import { createStore, useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { useShellPane } from "./paneContext";

// One budget per window, independent of the number of panes. Visible
// documents never compete for these slots.
export const pageCachePolicy = { capacity: 3, keepMs: 180_000, subscribeMs: 15_000 };

interface Page {
  tabId: string;
  paneId: string;
  hidden: boolean;
  onEvict?: () => void;
}

export function createPageCache(policy: typeof pageCachePolicy) {
  const store = createStore<readonly Page[]>(() => []);
  function remove(page: Page) {
    const pages = store.getState();
    if (pages.includes(page)) store.setState(pages.filter(p => p !== page), true);
  }
  function trim() {
    // Wait for all layout effects of this switch. In particular the
    // incoming tab may itself have been the least recently used.
    const pages = store.getState();
    const hidden = pages.filter(p => p.hidden);
    if (hidden.length <= policy.capacity) return;
    const evict = new Set(hidden.slice(0, hidden.length - policy.capacity));
    // Only displacement by a newly hidden document offers a native view.
    // Expiry, revocation, pressure, crashes and normal close release it.
    for (const page of evict) page.onEvict?.();
    store.setState(pages.filter(p => !evict.has(p)), true);
  }
  function register(page: Page) {
    if (!policy.capacity) return;
    store.setState(pages => [...pages, page], true);
    if (!page.hidden) return () => { remove(page); };
    queueMicrotask(trim);
    const expiry = setTimeout(() => { remove(page); }, policy.keepMs);
    return () => {
      clearTimeout(expiry);
      remove(page);
    };
  }
  return { store, register };
}

const cache = createPageCache(pageCachePolicy);

// Registration belongs to the mounted document, not a tab kind. Losing
// the live surface, changing providers, a crash or switching to Original
// removes it, even if the user hasn't returned to that tab.
export function useCacheablePage(tabId: string, onEvict: (() => void) | undefined) {
  const pane = useShellPane();
  const paneId = pane?.paneId;
  const hidden = !!pane?.background;
  useLayoutEffect(() => {
    if (!onEvict || !paneId) return;
    const drop = cache.register({ tabId, paneId, hidden, onEvict });
    if (!hidden || !drop) return drop;
    window.addEventListener("cf-page-pressure", drop);
    return () => {
      window.removeEventListener("cf-page-pressure", drop);
      drop();
    };
  }, [tabId, paneId, onEvict, hidden]);
}

export function useRetainedPages(paneId: string) {
  return useStore(cache.store, useShallow(pages => pages.filter(p => p.paneId === paneId).map(p => p.tabId)));
}
