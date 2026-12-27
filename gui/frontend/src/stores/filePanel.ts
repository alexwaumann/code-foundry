/**
 * Opening files and diffs as tabs (surfaces/files.ts, surfaces/diff.ts) through the host seam
 * (shell/host.ts): the layout places them. The Diff tab's Open file opens a File tab; path chips open
 * File tabs through openFileInPanel too.
 */
import { DEFAULT_BASE, DEFAULT_HEAD, DIFF_TITLE, diffTab, type DiffTarget } from "@/surfaces/diffTarget";
import { fileOfTab, fileTab, type FileTarget } from "@/surfaces/fileTarget";
import { resolvePath } from "@/lib/filePath";
import { isUnplaced } from "@/lib/threadSetup";
import { findTab, openTab, tabPlace, targetOf, threadOfTarget, type Tab, type TabTarget } from "@/shell/host";
import { viewRoles } from "@/api/viewRoles";
import { findOf, pressPagePath } from "@/components/files/pagePath";
import { preloadFor } from "@/components/page/pagePreload";
import { pressComparison } from "./diffPrefetch";
import { showFileAgain } from "./fileShows";
import { getViewChoice, pageSurface } from "./pluginViews";
import { useProjectsStore } from "./projects";
import { useThreadsStore } from "./threads";
import { HOME, useUiStore } from "./ui";

/**
 * Opens (or activates) a file's tab in a panel ("current": the window's selection) and
 * shows the panel; an open tab of the same file moves to the new line. A tab that is its
 * thread's page (page.open) stays one when the file opens again another way (a
 * path chip), so its bridge keeps working, and a thread's open request to edit it stays
 * until it is saved or dismissed; a new request replaces it. `behind` leaves the tab's group
 * showing what it shows; `focus: false` (a thread's call) leaves the user's focus where it is.
 * Each opening at a line is numbered (FileTarget.seq), so the same line asked for again is news.
 * A project's file opened on a thread with no checkout yet is held (FileTarget.heldFor): it is
 * that project's own. The user opening again the file of an open tab shows it to that tab's
 * plugin's view, as the daemon does for a new tab (stores/fileShows.ts). False with no panel.
 */
export function openFileInPanel(target: TabTarget, file: FileTarget, opts: { behind?: string; focus?: boolean } = {}): boolean {
  const id = fileTab(file).id;
  const old = findTab(target, id);
  const was = old ? fileOfTab(old) : null;
  const thread = threadOfTarget(target);
  const held = was?.heldFor ?? (file.project && isUnplaced(useThreadsStore.getState().byId[thread]) ? thread : "");
  const keeps = {
    ...(was?.page && !file.page ? { page: was.page } : {}),
    ...(was?.ask && !file.ask ? { ask: was.ask, edit: true } : {}),
    ...(held ? { heldFor: held } : {}),
    ...(file.line ? { seq: Math.max(Date.now(), (was?.seq ?? 0) + 1) } : {}),
  };
  if (!old && !appPage.test(file.path)) pressPath({ ...file, ...keeps });
  const opened = openTab(target, fileTab({ ...file, ...keeps }), opts);
  if (opened && old && opts.focus !== false && opts.behind === undefined) showFileAgain(old.id, resolvePath(file.base, file.path));
  return opened;
}

/** An HTML page shows as the app's own page in its tab (file.open's look), not in the file view. */
const appPage = /\.html?$/i;

/**
 * The pointer pressed something whose click opens the file's tab (openFileInPanel): when a
 * plugin's page draws files, its document loads from now (pagePreload.ts), and not from the click.
 * Nothing when the file's tab is open already: the click only shows it.
 */
export function pressFile(target: TabTarget, file: FileTarget): void {
  if (appPage.test(file.path) || findTab(target, fileTab(file).id)) return;
  preloadFor(viewRoles.file.opens, undefined, file.path);
  pressPath(file);
}

/** A plugin's page draws the file: the file it gets is looked for from now (pagePath.ts). */
function pressPath(file: FileTarget) {
  if (pageSurface(getViewChoice("file", resolvePath(file.base, file.path)))) pressPagePath(findOf(file));
}

/**
 * Opens a file that belongs to no project (a skill's SKILL.md: `path` in the folder `dir`,
 * under home) as a tab for what the window shows, whatever that is: a File tab reads
 * by path, so any panel can hold it. A selection with no panel of its own (`none`, which
 * draws the home composer) goes to the home composer, whose panel it is. False when no panel
 * took it.
 */
export function openLooseFile(dir: string, path: string): boolean {
  const ui = useUiStore.getState();
  if (targetOf(ui.selection) === null) ui.select(HOME);
  return openFileInPanel("current", { project: "", base: dir, path });
}

/** Opens (or activates) a checkout's Diff tab in a panel; an open one takes the new sources and file. `focus: false`: a thread's call. */
export function openDiffInPanel(target: TabTarget, diff: DiffTarget, title?: string, opts: { focus?: boolean } = {}): boolean {
  return openTab(target, diffTab(diff, title), opts);
}

/**
 * Opens (or activates) a checkout's Diff tab, keeping what an open one compares and shows,
 * and shows it with the focus: the thread info card's Changes rows and the Projects page's
 * checkout menus. `own`: the thread's cwd checkout, whose title names no project.
 * False with nothing selected.
 */
export function openCheckoutDiff(target: TabTarget, project: string, worktree: string, own = false): boolean {
  const fresh = checkoutDiffTab(project, worktree, own);
  const open = findTab(target, fresh.id);
  return openTab(target, open ?? fresh);
}

function checkoutDiffTab(project: string, worktree: string, own: boolean): Tab {
  // Named at once, not when it first reads: a thread's checkouts often share a branch, and two plain "Diff" tabs tell nothing apart.
  const title = own ? DIFF_TITLE : `${DIFF_TITLE} · ${useProjectsStore.getState().byId[project]?.name ?? project}`;
  return diffTab({ project, worktree, base: DEFAULT_BASE, head: DEFAULT_HEAD, file: "", oldPath: "", own }, title);
}

/**
 * The pointer pressed something whose click opens the checkout's Diff tab (openCheckoutDiff): the
 * page that draws it compares the checkout from now (stores/diffPrefetch.ts), with a new tab's
 * sides. Nothing when the tab is open already: the click only shows it, as it is.
 */
export function pressCheckoutDiff(target: TabTarget, project: string, worktree: string, own = false): void {
  if (findTab(target, checkoutDiffTab(project, worktree, own).id)) return;
  pressComparison({ project, worktree }, target);
}

/**
 * A panel's last tab of a kind (strip order, the first group's strip then the second's),
 * which the surface's letter brings back; null without one.
 */
export function lastTabOf(kind: string, panelKey: string): Tab | null {
  const { tabs } = tabPlace(panelKey);
  for (let i = tabs.length - 1; i >= 0; i--) {
    const t = tabs[i];
    if (t?.kind === kind) return t;
  }
  return null;
}
