/**
 * Close and Close others from a tab's context menu (docs/notes/tab-close-others.md): asked as
 * cmd+w asks (shell/closeTab.ts), then the keyboard follows into the focused pane as after the
 * key (shell/keyPresenters.ts). The menu's trigger may be gone by then, so the menu does not hand
 * the focus back to it (`takeClosedFromMenu`).
 */
import { afterRev, type LayoutCommandResult } from "./commands";
import { closeOtherTabsAsked, closeTabAsked } from "./closeTab";
import { useLayoutStore } from "@/stores/layout";
import { requestPaneFocus } from "@/stores/shellView";

let closedFromMenu = "";

/** As the tab's menu closes: true when a close was picked in it (the menu leaves the focus alone). */
export function takeClosedFromMenu(tabId: string): boolean {
  if (closedFromMenu !== tabId) return false;
  closedFromMenu = "";
  return true;
}

async function follow(r: Promise<LayoutCommandResult | null>): Promise<void> {
  const res = await r;
  if (!res) return;
  await afterRev(res.revision);
  const s = useLayoutStore.getState();
  const pane = s.spaces[s.currentSpaceId]?.focus ?? "";
  if (pane) requestPaneFocus(pane);
}

/** The menu's Close: tab.close for this tab, asked first. */
export function closeFromMenu(tabId: string): Promise<void> {
  closedFromMenu = tabId;
  return follow(closeTabAsked(tabId));
}

/** The menu's Close others: tab.close-others keeping this tab, each other tab asked first. */
export function closeOthersFromMenu(tabId: string): Promise<void> {
  closedFromMenu = tabId;
  return follow(closeOtherTabsAsked(tabId));
}
