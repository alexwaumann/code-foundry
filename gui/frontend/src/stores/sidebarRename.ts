/**
 * Where a sidebar rename happens (docs/notes/rename-flow.md). The rename field lives in the
 * thread's row of the expanded list, so starting one makes that row drawn: the sidebar leaves the
 * rail, the row's section opens, and the list scrolls to it (ShellSidebarList). A thread with no
 * row anywhere in the list (a child thread, a resident one, one of another space that Needs you
 * does not list) is renamed in the palette's name prompt instead.
 */
import { buildShellSections, shellRows, type ShellListOptions, type ShellRow } from "@/lib/shellSections";
import { getUiContext } from "./context";
import { getShellListOptions, getShellListThreads } from "./shellList";
import { useShellSidebarStore } from "./shellSidebar";
import { useUiStore } from "./ui";

/** The command the palette's prompt runs (stores/threadActions.ts THREAD_COMMANDS.rename; not imported: it pulls in the compose stores). */
const RENAME_COMMAND = "thread.rename";

const EVERY_SECTION_OPEN = {
  needsCollapsed: false,
  activeCollapsed: false,
  workingCollapsed: false,
  snoozedCollapsed: false,
  archivedCollapsed: false,
} satisfies Partial<ShellListOptions>;

function rowOf(threadId: string, opts: ShellListOptions): ShellRow | undefined {
  return shellRows(buildShellSections(getShellListThreads(), opts)).find((r) => r.kind === "thread" && r.threadId === threadId);
}

/** Whether the expanded list draws a row for the thread as its sections are now (the rail draws none). */
export function renameRowListed(threadId: string): boolean {
  return useUiStore.getState().sidebarExpanded && rowOf(threadId, getShellListOptions()) !== undefined;
}

/** Opens the section a row is in (Needs you, Active, or a footer). */
function openSection(row: ShellRow): void {
  switch (row.section) {
    case "needs":
      useShellSidebarStore.setState({ needsCollapsed: false });
      return;
    case "working":
      useUiStore.setState({ workingCollapsed: false });
      return;
    case "snoozed":
      useUiStore.setState({ snoozedCollapsed: false });
      return;
    case "archived":
      useUiStore.setState({ archivedCollapsed: false });
      return;
    default:
      useShellSidebarStore.setState({ activeCollapsed: false });
  }
}

/** Starts a rename of a thread: in its sidebar row (revealed), or in the palette's prompt when it has none. */
export function revealAndRename(threadId: string): void {
  const row = rowOf(threadId, { ...getShellListOptions(), ...EVERY_SECTION_OPEN });
  if (!row) {
    // Deferred: picked inside the palette, the palette closes after the presenter runs.
    queueMicrotask(() => {
      useUiStore.getState().openPalette("", RENAME_COMMAND, getUiContext({ kind: "thread", id: threadId }));
    });
    return;
  }
  openSection(row);
  const ui = useUiStore.getState();
  if (!ui.sidebarExpanded) ui.toggleSidebar();
  ui.setRenaming(threadId);
}
