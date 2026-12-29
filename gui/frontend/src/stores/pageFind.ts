import { create } from "zustand";
import { subscribeTabs } from "@/shell/host";
import { useLayoutStore } from "./layout";
import { useUiStore } from "./ui";

/**
 * The find in a page: one session per page while its bar is open, by the page's tab id, or an
 * id of its own for a page that is in no tab of its own. The page searches itself
 * (internal/preview/find.js) and says what it found, so only the query and the count are here.
 */
interface PageFindSession {
  query: string;
  /** Raised to ask the bar's field to take the keyboard and select its query. */
  focusSeq: number;
  /** The last request the bar took: a bar that comes back with its tab does not take the keyboard. */
  focusedSeq: number;
  found: PageFound;
}

/** "n of m" as the page last said; `index` is -1 and `total` 0 until it does. */
export interface PageFound {
  index: number;
  total: number;
  capped: boolean;
  /** The page has answered for this query. */
  answered: boolean;
}

export const usePageFindStore = create<{ byPage: Readonly<Record<string, PageFindSession>> }>(() => ({ byPage: {} }));

const NOTHING: PageFound = { index: -1, total: 0, capped: false, answered: false };

function update(key: string, change: (s: PageFindSession | undefined) => PageFindSession | undefined): void {
  usePageFindStore.setState((st) => {
    const prev = st.byPage[key];
    const next = change(prev);
    if (next === prev) return st;
    if (next) return { byPage: { ...st.byPage, [key]: next } };
    const { [key]: _gone, ...rest } = st.byPage;
    return { byPage: rest };
  });
}

/** A page on screen that can be searched. */
export interface PageFindHost {
  /** The keyboard in it means this page: its tab, or its own box when it fills none. */
  root: HTMLElement;
  paneId: string | null;
  /** Goes to the next (1) or previous (-1) match. */
  step: (dir: 1 | -1) => void;
  /** The bar opened or was asked for again: the shell takes the keyboard from the page. */
  opened: () => void;
  /** The bar is closing: the keyboard goes back into the page, the current match selected. */
  finish: () => void;
}

const hosts = new Map<string, PageFindHost>();
let lastKeyboard: string | null = null;

/** The page can be searched until the returned release runs. */
export function registerPageFindHost(key: string, host: PageFindHost): () => void {
  hosts.set(key, host);
  return () => {
    if (hosts.get(key) === host) hosts.delete(key);
  };
}

/** Whether some page on screen can be searched: the palette lists the verbs only then. */
export function canSearchPage(): boolean {
  return hosts.size > 0;
}

/** The page whose tab or box an element is in; null for none. */
export function pageFindAt(el: Element | null): string | null {
  if (!el) return null;
  for (const [key, h] of hosts) if (h.root.contains(el)) return key;
  return null;
}

/** The keyboard went into this page: where a find from the palette or the CLI goes. */
export function notePageKeyboard(key: string): void {
  lastKeyboard = key;
}

/** Opens the page's bar, or asks an open one to take the keyboard and select its query. */
export function openPageFind(key: string): void {
  update(key, (s) => {
    const base = s ?? { query: "", focusSeq: 0, focusedSeq: 0, found: NOTHING };
    return { ...base, focusSeq: base.focusSeq + 1 };
  });
  hosts.get(key)?.opened();
}

export function closePageFind(key: string): void {
  update(key, () => undefined);
}

/** Escape or × in the bar: the keyboard goes back into the page, then the session ends. */
export function finishPageFind(key: string): void {
  hosts.get(key)?.finish();
  closePageFind(key);
}

/** Goes to the next (1) or previous (-1) match, wrapping. With the bar closed it opens instead. */
export function stepPageFind(key: string, dir: 1 | -1): void {
  if (usePageFindStore.getState().byPage[key]) hosts.get(key)?.step(dir);
  else openPageFind(key);
}

export function setPageFindQuery(key: string, query: string): void {
  update(key, (s) => (s && s.query !== query ? { ...s, query } : s));
}

/** What the page found, or null: it does not answer. */
export function setPageFound(key: string, found: Omit<PageFound, "answered"> | null): void {
  update(key, (s) => {
    if (!s) return s;
    const next = found ? { ...found, answered: true } : NOTHING;
    const { index, total, capped, answered } = s.found;
    return next.index === index && next.total === total && next.capped === capped && next.answered === answered ? s : { ...s, found: next };
  });
}

/** The bar acted on focus requests up to `seq`. */
export function pageFindFocused(key: string, seq: number): void {
  update(key, (s) => (s ? { ...s, focusedSeq: seq } : s));
}

/**
 * The page a find goes to. The pane with the focus decides, since the keyboard in a page is in
 * another web view, which `activeElement` does not show: in it the page with the keyboard, or
 * that last had it, then any. With no page there, the last one that had it, else one on screen.
 */
function pageInFront(): string | undefined {
  const { spaces, currentSpaceId } = useLayoutStore.getState();
  const pane = spaces[currentSpaceId]?.focus;
  const here = pageFindAt(document.activeElement);
  const last = lastKeyboard !== null && hosts.has(lastKeyboard) ? lastKeyboard : null;
  const focused = [...hosts].flatMap(([key, h]) => (h.paneId !== null && h.paneId === pane ? [key] : []));
  return [here, last].find((key) => key !== null && focused.includes(key)) ?? focused[0] ?? here ?? last ?? hosts.keys().next().value;
}

export type PageFindAction = "open" | "next" | "previous";

/** Runs a find verb on one page. */
export function actOnPageFind(key: string, action: PageFindAction): void {
  if (action === "open") openPageFind(key);
  else stepPageFind(key, action === "next" ? 1 : -1);
}

/**
 * page.find, page.find.next and page.find.previous in this window (keys/bindings.ts,
 * stores/views.ts). True when a page was there to act on.
 */
export function presentPageFind(action: PageFindAction): boolean {
  const key = pageInFront();
  if (key === undefined) return false;
  afterPalette(() => { actOnPageFind(key, action); });
  return true;
}

// A tab that closes takes its session with it.
subscribeTabs((now, prev) => {
  for (const key of Object.keys(usePageFindStore.getState().byPage)) {
    const has = (places: typeof now) => Object.values(places).some((place) => place.tabs.some((tab) => tab.id === key));
    if (has(prev) && !has(now)) closePageFind(key);
  }
});

/** Picked in the palette, which hands the keyboard back as it closes: the bar takes it after that. */
function afterPalette(run: () => void): void {
  if (!useUiStore.getState().palette.open) {
    run();
    return;
  }
  const stop = useUiStore.subscribe((s) => {
    if (s.palette.open) return;
    stop();
    setTimeout(run, 0);
  });
}
