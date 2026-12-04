/**
 * The sidebar rename in progress, held outside its field (docs/notes/rename-flow.md): the field
 * (components/sidebar/SidebarRow.tsx RenameField) is uncontrolled and lives in a virtualized row,
 * so a row that moves between the list's panels (Active to Working on a status change) is a new
 * field. The new one resumes from this record: the typed text, the caret, the name the rename
 * opened with and the element the keyboard goes back to. A plain module, not a store: nothing
 * renders from it, and a keystroke must not notify the rows.
 */

export interface RenameDraft {
  id: string;
  /** The field's text as typed. */
  value: string;
  /** The name the rename opened with: an untouched commit of it is no rename. */
  opened: string;
  /** What had the keyboard when the rename began (Enter and Escape give it back). */
  returnTo: Element | null;
  /** The caret or selection: null until the field noted one. */
  selection: readonly [number, number] | null;
}

let current: RenameDraft | null = null;

/** The record of thread `id`'s rename; null when none (or another thread's) is held. */
export function renameDraftOf(id: string): RenameDraft | null {
  return current?.id === id ? current : null;
}

/** The record of thread `id`'s rename, started from `name` when there is none. */
export function resumeRenameDraft(id: string, name: string, returnTo: Element | null): RenameDraft {
  if (current?.id !== id) current = { id, value: name, opened: name, returnTo, selection: null };
  return current;
}

/** Notes the field's text and caret. */
export function noteRenameDraft(id: string, value: string, selection: readonly [number, number] | null): void {
  if (current?.id !== id) return;
  current = { ...current, value, selection: selection ?? current.selection };
}

/** Drops the record (of `id` only, when given). */
export function clearRenameDraft(id?: string): void {
  if (id === undefined || current?.id === id) current = null;
}
