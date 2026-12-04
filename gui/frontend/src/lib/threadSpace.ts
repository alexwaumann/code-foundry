/**
 * Whether a thread lives in no space (shell/drag/threadSource.ts): an archived thread with no tab
 * open. Opening it puts it in the space it opens in; until then no space holds it, so nothing
 * moves it to one: a drag onto a space tab does nothing, and the row and bulk menus offer no
 * Move to space ▸ (docs/notes/sidebar-bulk-select.md). An archived thread whose tab is open lives
 * where its tab is, like any other.
 */
export function livesInNoSpace(archived: boolean, tabOpen: boolean): boolean {
  return archived && !tabOpen;
}
