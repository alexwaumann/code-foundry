/**
 * The row that project.open --worktree asks a Projects tab for lives in the tab's params, so that a
 * plugin's view reads it as the built-in page does. Whatever draws the tab clears it once its cursor
 * is on the row (`setLocation({ worktree: null })`). A page that never does must still not take the
 * cursor back to that row later, so the window takes the ask out itself: from a tab that was on
 * screen with one once it is not, and from every Projects tab off screen when it starts (an ask is
 * the moment's, and a restart is past it). The layout, its current space too, is one for every
 * window, so a tab on screen at the start may be another window's that has yet to show its row:
 * that one is left for when it leaves the screen.
 */
import { setTabParams } from "@/shell/host";
import { movedProjects } from "@/surfaces/pageLocation";
import { useLayoutStore, type LayoutState, type TabEntry } from "./layout";

const ASK = "worktree";

function onScreen(s: LayoutState, tab: TabEntry): boolean {
  const pane = s.panes[tab.paneId];
  return Boolean(pane && pane.active === tab.id && pane.spaceId === s.currentSpaceId && !pane.collapsed);
}

function clear(id: string): void {
  setTabParams("current", id, (now) => movedProjects(now, { worktree: null }));
}

/** Starts the tidy; the returned function stops it. */
export function startProjectsAskTidy(): () => void {
  // The tabs with an ask that have been on screen since it was made.
  const shown = new Set<string>();
  let started = false;
  const tidy = (s: LayoutState) => {
    if (!s.loaded) return;
    const first = !started;
    started = true;
    const asking = new Set<string>();
    for (const tab of Object.values(s.tabs)) {
      if (tab.kind !== "projects" || !tab.params[ASK]) continue;
      asking.add(tab.id);
      const now = onScreen(s, tab);
      if (now) shown.add(tab.id);
      else if (first || shown.has(tab.id)) {
        shown.delete(tab.id);
        clear(tab.id);
      }
    }
    for (const id of shown) if (!asking.has(id)) shown.delete(id);
  };
  tidy(useLayoutStore.getState());
  return useLayoutStore.subscribe((s, prev) => {
    if (s.currentSpaceId === prev.currentSpaceId && s.panes === prev.panes && s.tabs === prev.tabs && s.loaded === prev.loaded) return;
    tidy(s);
  });
}
