import type { DialogDraft } from "./windowDialog";
import { pagePreferences } from "@/api/plugin";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";
import { useLayoutStore } from "@/stores/layout";
import { savedPlace, withPlace } from "@/pagelib/code/place";
import { readingShared } from "./sharedPreferences";

interface TabState {
  tabId: string;
  /** The app's side of the tab shows in place of the page: its details, or the original view. */
  other?: boolean;
  draft?: unknown;
  dialogs?: Map<string, DialogDraft>;
  scroll?: { x: number; y: number };
  // Compatibility with older daemons without preference storage.
  state?: unknown;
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
  if (draft) rememberTab(tabId, identity, { draft });
  return !!draft;
}

useLayoutStore.subscribe((s, prev) => {
  if (s.tabs === prev.tabs) return;
  for (const tabId of leftAt.keys()) if (!(tabId in s.tabs)) leftAt.delete(tabId);
  for (const [key, state] of tabs) if (!(state.tabId in s.tabs)) tabs.delete(key);
});

// One in-flight write and at most one replacement per binding. A quick
// remount must see the last edit even before the daemon has committed it.
const writing = new Map<string, string>();

export async function loadPreferences(instance: string, id: string, signal: AbortSignal): Promise<unknown> {
  const pending = writing.get(id);
  const takeShared = readingShared(instance);
  const { state, shared } = await pagePreferences(instance, id, {}, signal);
  if (!signal.aborted) takeShared(shared);
  const json = pending ?? state;
  return json ? JSON.parse(json) as unknown : null;
}

export async function savePreferences(instance: string, id: string, json: string) {
  const busy = writing.has(id);
  writing.set(id, json);
  if (busy) return;
  for (;;) {
    try {
      await pagePreferences(instance, id, { state: json });
    } catch (err) {
      if (writing.get(id) === json) {
        notify({ level: "error", id: "page-write-" + id, title: "Could not save plugin preferences", description: errorMessage(err) });
      }
    }
    const next = writing.get(id);
    if (next === undefined || next === json) {
      writing.delete(id);
      return;
    }
    json = next;
  }
}
