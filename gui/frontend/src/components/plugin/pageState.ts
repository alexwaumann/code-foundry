import type { DialogDraft } from "./windowDialog";
import { pagePreferences } from "@/api/plugin";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";
import { subscribeTabs } from "@/shell/host";

interface TabState {
  tabId: string;
  standard?: boolean;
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

subscribeTabs((places) => {
  if (!tabs.size) return;
  const live = new Set<string>();
  for (const place of Object.values(places)) for (const tab of place.tabs) live.add(tab.id);
  for (const [key, state] of tabs) if (!live.has(state.tabId)) tabs.delete(key);
});

// One in-flight write and at most one replacement per binding. A quick
// remount must see the last edit even before the daemon has committed it.
const writing = new Map<string, string>();

export async function loadPreferences(instance: string, id: string, signal: AbortSignal): Promise<unknown> {
  const pending = writing.get(id);
  if (pending !== undefined) return JSON.parse(pending) as unknown;
  const json = await pagePreferences(instance, id, undefined, signal);
  return json ? JSON.parse(json) as unknown : null;
}

export async function savePreferences(instance: string, id: string, json: string) {
  const busy = writing.has(id);
  writing.set(id, json);
  if (busy) return;
  for (;;) {
    try {
      await pagePreferences(instance, id, json);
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
