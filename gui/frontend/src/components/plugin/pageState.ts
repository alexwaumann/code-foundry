import type { DialogDraft } from "./windowDialog";
import { pagePreferences, type PagePreferencesView } from "@/api/plugin";
import { pageFailure } from "@/api/pageFailure";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";
import { useLayoutStore } from "@/stores/layout";
import { savedPlace, withPlace } from "@/pagelib/code/place";
import type { PageResult } from "@/pagelib/result";
import { readingShared } from "./sharedPreferences";
import { copyViewPreferences } from "./viewCopies";

interface TabState {
  tabId: string;
  /** The app's side of the tab shows in place of the page: its details, or the original view. */
  other?: boolean;
  draft?: unknown;
  dialogs?: Map<string, DialogDraft>;
  scroll?: { x: number; y: number };
}

const tabs = new Map<string, TabState>();
export function tabState(identity: string) {
  return tabs.get(identity);
}

export function rememberTab(tabId: string, identity: string, patch: Partial<TabState>) {
  const next = { ...tabs.get(identity), ...patch, tabId };
  tabs.delete(identity);
  tabs.set(identity, next);
  // A single tab can visit many contexts and view keys.
  if (tabs.size > 64) tabs.delete(tabs.keys().next().value ?? "");
}

/** Where the reader of a tab's file was when the app's editor was done with it. */
interface LeftAt {
  path: string;
  line: number;
  /** The opening at a line that the tab still has, which is not to be followed again. */
  seq?: number | undefined;
}
const leftAt = new Map<string, LeftAt>();

/** The page that the tab shows next has its reader there, in a `Code` of the file. */
export function leaveReaderAt(tabId: string, at: LeftAt) {
  leftAt.set(tabId, at);
}

/** Puts that place where `Code` keeps its own (the draft's "cf.code"). True when there was one. */
export function landReader(tabId: string, identity: string): boolean {
  const at = leftAt.get(tabId);
  if (!at) return false;
  leftAt.delete(tabId);
  const before = tabs.get(identity)?.draft;
  const draft = withPlace(before, at.path, { ...savedPlace(before, at.path), line: at.line, offset: 0, left: 0, ...(at.seq !== undefined && { reveal: at.seq }) });
  rememberTab(tabId, identity, { draft });
  return true;
}

useLayoutStore.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  for (const tabId of leftAt.keys()) if (!(tabId in s.tabs)) leftAt.delete(tabId);
  for (const [key, state] of tabs) if (!(state.tabId in s.tabs)) tabs.delete(key);
});

// One in-flight write and at most one replacement per binding. A quick
// remount must see the last edit even before the daemon has committed it.
const writing = new Map<string, { json: string; told: ((result: PageResult<null>) => void)[] }>();
/** When the last write of each binding ended (performance.now()), however it went. */
const wroteAt = new Map<string, number>();
/** The newest time evicted from wroteAt: a binding not in it may have been written up to then. */
let wroteFloor = -Infinity;

/**
 * A page's preferences as its view brought them (PluginPage.preferences), when they are what Store
 * would answer now. The edit on its way wins, as in loadPreferences. A write that ended after the
 * view's stream opened may have reached the daemon after it read them: undefined, and the page asks
 * Store. Reads nothing and changes nothing, so it is called while rendering.
 */
export function viewPreferences(id: string, view: PagePreferencesView | undefined): { state: unknown } | undefined {
  if (!view) return;
  const pending = writing.get(id)?.json;
  if (pending === undefined && (wroteAt.get(id) ?? wroteFloor) >= view.since) return;
  const json = pending ?? view.state;
  return { state: json ? JSON.parse(json) as unknown : null };
}

export async function loadPreferences(instance: string, id: string, signal: AbortSignal): Promise<unknown> {
  const pending = writing.get(id)?.json;
  const takeShared = readingShared(instance);
  const { state, shared } = await pagePreferences(instance, id, {}, signal);
  if (!signal.aborted) {
    takeShared(shared);
    // What the window's own view kept, once, for the built-in that took its place.
    void copyViewPreferences(instance, id);
  }
  const json = pending ?? state;
  return json ? JSON.parse(json) as unknown : null;
}

/** Resolves once the daemon has this value, or a later one of the page that took its place. */
export function savePreferences(instance: string, id: string, json: string): Promise<PageResult<null>> {
  return new Promise(tell => {
    const busy = writing.get(id);
    if (busy) {
      busy.json = json;
      busy.told.push(tell);
      return;
    }
    const write = { json, told: [tell] };
    writing.set(id, write);
    void save(instance, id, write);
  });
}

async function save(instance: string, id: string, write: { json: string; told: ((result: PageResult<null>) => void)[] }) {
  let last: string;
  let result: PageResult<null>;
  do {
    last = write.json;
    const told = write.told.splice(0);
    try {
      await pagePreferences(instance, id, { state: last });
      result = { ok: true, data: null };
    } catch (err) {
      result = pageFailure(err);
      if (write.json === last) {
        notify({ level: "error", id: "page-write-" + id, title: "Could not save plugin preferences", description: errorMessage(err) });
      }
    }
    wroteAt.delete(id);
    wroteAt.set(id, performance.now());
    if (wroteAt.size > 256) {
      const [oldest, at] = wroteAt.entries().next().value ?? ["", -Infinity];
      wroteAt.delete(oldest);
      wroteFloor = Math.max(wroteFloor, at);
    }
    // The next value has what this one had.
    if (!result.ok && write.json !== last) write.told.unshift(...told);
    else for (const tell of told) tell(result);
  } while (write.json !== last);
  writing.delete(id);
  for (const tell of write.told) tell(result);
}
