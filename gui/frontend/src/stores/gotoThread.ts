/**
 * Go to Thread's presentation and its hand-off (thread.goto). The page is a page of the command
 * palette (components/palette/GotoThread.tsx).
 */
import type { GotoThreadCandidate } from "@/lib/gotoThread";
import { inSidebar } from "@/lib/inSidebar";
import { isSnoozed } from "@/lib/snooze";
import { threadRowModel } from "@/lib/threadRow";
import { spaceOfThread, useLayoutStore } from "./layout";
import { openThread } from "./openThread";
import { useProjectsStore } from "./projects";
import { closeQuietly } from "./threadSearch";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { useWorkspacesStore } from "./workspaces";

/**
 * thread.goto in this window: the palette's Go to Thread page, its field starting with `query`.
 * Deferred, so that picked in the palette (which closes after a presenter runs) it reopens on
 * the page. Works from any view; the CLI's ShowView reaches every window.
 */
export function presentGotoThread(query = ""): boolean {
  queueMicrotask(() => {
    useUiStore.getState().openThreadsPalette(query);
  });
  return true;
}

/**
 * Enter (or a click) on a row: the thread opens as a click on its sidebar row opens it
 * (openThread: its tab focused, in another space too, or opened in the focused pane), its
 * prompt focused. The palette closes without handing the keyboard back: the thread takes it.
 */
export function openGotoThread(threadId: string): void {
  closeQuietly();
  openThread(threadId);
}

/**
 * The page's candidates as the stores hold them now: the user's top-level threads
 * (ThreadsData.order, owned ones left out; a thread another thread created is its creator's
 * and is not listed, as in the sidebar: lib/inSidebar), each with its place as the sidebar names it (the workspace set's
 * label, the project, or "No project"; lib/threadRow), whether it is in the window's current
 * space, and its linked pull requests' numbers. A getter, not a hook: the page ranks once
 * when it opens and again when a thread is added or removed, so working threads do not
 * reorder the list under the keys.
 */
export function gotoCandidatesNow(): GotoThreadCandidate[] {
  const { byId, order } = useThreadsStore.getState();
  const projects = useProjectsStore.getState();
  const workspaces = useWorkspacesStore.getState();
  const layout = useLayoutStore.getState();
  const out: GotoThreadCandidate[] = [];
  for (const id of order) {
    const t = byId[id];
    if (t === undefined || !inSidebar(t, byId)) continue;
    const m = threadRowModel({ ...t, projectCount: t.projectIds.length }, projects, workspaces);
    out.push({
      id,
      name: t.name,
      place: m.set ?? m.project,
      archived: t.archivedAtMs !== null,
      snoozed: isSnoozed(t),
      inCurrentSpace: spaceOfThread(layout, id) === layout.currentSpaceId,
      activityMs: t.lastActivityAtMs ?? t.createdAtMs ?? 0,
      prNumbers: t.linkedPullRequests.map((l) => l.number),
    });
  }
  return out;
}
