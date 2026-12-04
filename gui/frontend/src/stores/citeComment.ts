/**
 * What closes or saves a thread's comment popover (docs/notes/citations.md, "The comment
 * stays open"): only Save, Cancel or Escape in it, and a click on another composer chip of
 * the thread, which saves first. Apart from stores/cite (which holds the state) because
 * saving writes the draft (stores/compose).
 */
import { newCitationId } from "@/lib/citation";
import { dropComment, endEdit, focusCiteTarget, getCommentText, getEditing, getOpenComment, insertCite, requestEdit } from "./cite";
import { findCitation, putCitation } from "./compose";

/**
 * Saves a thread's open comment: an edit stores the comment (trimmed, emptied too) on its
 * chip and puts the keyboard back in the prompt after it; a new quote becomes a citation
 * whose chip goes in at the prompt's caret, or with `dropEmpty` and nothing typed, is
 * dropped (no chip). Then the popover closes.
 */
export function saveComment(draftKey: string, opts: { dropEmpty?: boolean } = {}): void {
  const open = getOpenComment(draftKey);
  if (!open) return;
  const text = getCommentText(draftKey).trim();
  dropComment(draftKey);
  if (open.editId) {
    const c = findCitation(draftKey, open.editId);
    if (c) putCitation(draftKey, { ...c, comment: text });
    endEditOf(draftKey, open.editId);
    return;
  }
  if (opts.dropEmpty && !text) return;
  const c = { ...open.body, id: newCitationId(), comment: text };
  putCitation(draftKey, c);
  window.getSelection()?.removeAllRanges();
  insertCite(draftKey, c.id);
}

/** Closes a thread's open comment without saving (Cancel, Escape in it). An edit puts the keyboard back in the prompt after its chip. */
export function cancelComment(draftKey: string): void {
  const open = getOpenComment(draftKey);
  if (!open) return;
  dropComment(draftKey);
  if (open.editId) endEditOf(draftKey, open.editId);
}

/** Ends a chip's edit (unless another chip's was asked for meanwhile) and goes back to the prompt, the caret after the chip. */
function endEditOf(draftKey: string, citationId: string): void {
  if (getEditing(draftKey) !== citationId) return;
  endEdit(draftKey);
  focusCiteTarget(draftKey);
}

/**
 * A composer chip was clicked: edit its comment. A comment open in the thread is saved first
 * (a new quote with nothing typed is dropped); the chip already being edited stays open.
 */
export function editChip(draftKey: string, citationId: string): void {
  const open = getOpenComment(draftKey);
  if (open?.editId === citationId) return;
  if (open) saveComment(draftKey, { dropEmpty: true });
  requestEdit(draftKey, citationId);
}
