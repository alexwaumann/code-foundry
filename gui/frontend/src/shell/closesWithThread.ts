/**
 * A linked tab's "Closes with thread" switch (docs/notes/tab-closes-with-thread.md): the row under
 * the strip and the tab's context menu run tab.closes-with-thread with the value they show.
 */
import type { TabEntry } from "@/stores/layout";
import { runLayoutCommand } from "./commands";

/** Its label: the row's words, the menu item, and the switch's name and tooltip when the words drop. */
export const CLOSES_WITH_THREAD = "Closes with thread";

/** Whether a tab has the switch: a tab linked to a thread, not a thread's own. */
export function hasClosesSwitch(tab: Pick<TabEntry, "kind" | "thread">): boolean {
  return tab.thread !== "" && tab.kind !== "thread";
}

/** Whether the switch is on: the tab closes and comes back with its thread. */
export function closesWithThread(tab: Pick<TabEntry, "stays">): boolean {
  return tab.stays !== true;
}

/** Sets it for tab. */
export function setClosesWithThread(tabId: string, on: boolean): Promise<unknown> {
  return runLayoutCommand("tab.closes-with-thread", { tab: tabId, on: String(on) });
}
