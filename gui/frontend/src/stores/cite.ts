/**
 * The citation flow's shared state: per thread, which composer chip's comment is being edited
 * and the open comment popover with its text; and the hand-offs between the pieces that do not
 * share a React tree: the thread's cite layer inserts a new citation into the composer
 * (registerCiteTarget), a composer chip or a sent chip asks the cite layer to go to the
 * quote's source (requestEdit, requestFlash), and the cite layer asks the timeline to bring
 * the quoted item's row into view (registerTimeline; the find bar's layer uses it too).
 */
import { create } from "zustand";
import type { CitationBody } from "@/lib/citation";
import type { PromptTag } from "@/lib/prompt";
import { draftThreadId, threadDraftKey } from "@/lib/threadDraft";

/** Where a cite surface hangs: a span of an answer's plain text, centred on a pointer x (px from the body's left) or the span's end. */
export interface CiteAnchor {
  itemId: string;
  start: number;
  end: number;
  x: number | "end";
}

/**
 * An open comment popover. It lives here, not in the cite layer, so it outlives the layer: a
 * thread tab switched away and back, or the thread moved to another pane, shows it again with
 * its text. Memory only.
 */
export interface OpenComment {
  /** Null: hangs above the composer chip being edited (its quote is not in the thread). */
  anchor: CiteAnchor | null;
  body: CitationBody;
  /** The draft citation being edited; null for a new one. */
  editId: string | null;
  /** The tint its span is painted in: the held selection (new) or the mark (an edit). */
  tint: "cf-cite-held" | "cf-cite-mark";
}

export interface CiteState {
  /**
   * Per draft key: the composer chip whose comment is being edited, asked
   * for (its quote being found) or open (the chip gets a ring).
   */
  editing: Readonly<Record<string, string>>;
  /** The open comment popover, at most one per draft key. */
  comments: Readonly<Record<string, OpenComment>>;
  /** Per draft key: what is typed in the open comment popover. */
  texts: Readonly<Record<string, string>>;
  /**
   * A sent chip's "Go to source": the cite layer scrolls to the quote and flashes it.
   * `hold` (the search dialog's hit) keeps the mark until the next click or key.
   */
  flash: { threadId: string; cite: CitationBody; seq: number; hold?: boolean } | null;
}

export const useCiteStore = create<CiteState>()(() => ({ editing: {}, comments: {}, texts: {}, flash: null }));

function without<T>(rec: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in rec)) return rec;
  const next = { ...rec };
  Reflect.deleteProperty(next, key);
  return next;
}

/** Edit a composer chip's comment (the thread's cite layer finds its quote and opens the popover there). See citeComment editChip for a click. */
export function requestEdit(draftKey: string, citationId: string): void {
  useCiteStore.setState((s) => (s.editing[draftKey] === citationId ? s : { editing: { ...s.editing, [draftKey]: citationId } }));
}

/** No chip of this draft is being edited any more. */
export function endEdit(draftKey: string): void {
  useCiteStore.setState((s) => (draftKey in s.editing ? { editing: without(s.editing, draftKey) } : s));
}

/** The chip being edited in a draft (asked for or open); undefined for none. */
export function getEditing(draftKey: string): string | undefined {
  return useCiteStore.getState().editing[draftKey];
}

export function useEditing(draftKey: string): string | null {
  return useCiteStore((s) => s.editing[draftKey] ?? null);
}

/** Whether a composer chip is the one being edited. */
export function useEditingCitation(draftKey: string, citationId: string): boolean {
  return useCiteStore((s) => s.editing[draftKey] === citationId);
}

/** Opens a thread's comment popover (replacing any open one) with this text in its field. */
export function openComment(draftKey: string, comment: OpenComment, text: string): void {
  useCiteStore.setState((s) => ({ comments: { ...s.comments, [draftKey]: comment }, texts: { ...s.texts, [draftKey]: text } }));
}

/** What is typed in a thread's comment popover. */
export function setCommentText(draftKey: string, text: string): void {
  useCiteStore.setState((s) => (draftKey in s.comments ? { texts: { ...s.texts, [draftKey]: text } } : s));
}

/** Closes a thread's comment popover, its text with it (the chip edit, if it was one, stays asked for: see citeComment). */
export function dropComment(draftKey: string): void {
  useCiteStore.setState((s) => (draftKey in s.comments || draftKey in s.texts ? { comments: without(s.comments, draftKey), texts: without(s.texts, draftKey) } : s));
}

export function getOpenComment(draftKey: string): OpenComment | undefined {
  return useCiteStore.getState().comments[draftKey];
}

export function getCommentText(draftKey: string): string {
  return useCiteStore.getState().texts[draftKey] ?? "";
}

export function useOpenComment(draftKey: string): OpenComment | null {
  return useCiteStore((s) => s.comments[draftKey] ?? null);
}

export function useCommentText(draftKey: string): string {
  return useCiteStore((s) => s.texts[draftKey] ?? "");
}

let flashSeq = 0;

/**
 * Go to source: the visible thread's cite layer scrolls to the quote and flashes it.
 * `hold`: the mark stays until the next click or key (an agent search's hit, opened).
 */
export function requestFlash(threadId: string, cite: CitationBody, opts: { hold?: boolean } = {}): void {
  useCiteStore.setState({ flash: { threadId, cite, seq: ++flashSeq, ...(opts.hold ? { hold: true } : {}) } });
}

/** The cite layer acts on a Go to source request: forget it, so it is not replayed when a layer mounts again. */
export function takeFlash(seq: number): void {
  useCiteStore.setState((s) => (s.flash?.seq === seq ? { flash: null } : s));
}

/** What a composer offers the cite layer (and the file finder, which puts an @ file at its caret). */
export interface CiteTarget {
  /** Inserts a citation tag at the caret and focuses the prompt after it. */
  insert(citationId: string): void;
  /** Inserts any tag at the caret the same way (the file finder's ⌘⏎). */
  insertTag(tag: PromptTag): void;
  /** Focuses the prompt with a collapsed caret (a clicked chip is no longer selected, so typing does not replace it). */
  focus(): void;
}

/**
 * Registrations per key, newest answering. A thread can show in two views at once (its pane
 * and the Needs you popup's inline thread, the floating composer):
 * each registers, the newest answers, and closing one hands back to the one still mounted.
 */
function registry<T>() {
  // Each registration is boxed, so one value registered twice is removed one at a time.
  const m = new Map<string, { v: T }[]>();
  return {
    /** Adds a registration; the returned function removes exactly this one (called again: nothing). */
    add(key: string, v: T): () => void {
      const entry = { v };
      const list = m.get(key) ?? [];
      list.push(entry);
      m.set(key, list);
      return () => {
        const cur = m.get(key);
        const i = cur?.indexOf(entry) ?? -1;
        if (!cur || i < 0) return;
        cur.splice(i, 1);
        if (cur.length === 0) m.delete(key);
      };
    },
    top(key: string): T | undefined {
      return m.get(key)?.at(-1)?.v;
    },
  };
}

const targets = registry<CiteTarget>();
const threadDrafts = registry<string>();

/** A composer offers to take citations (the thread composer, by its draft key). Returns the unregister. */
export function registerCiteTarget(draftKey: string, target: CiteTarget): () => void {
  const remove = targets.add(draftKey, target);
  const threadId = draftThreadId(draftKey);
  if (threadId === null) return remove;
  const unregister = threadDrafts.add(threadId, draftKey);
  return () => {
    remove();
    unregister();
  };
}

/** For tools inserting into the on-screen composer. Sends always use their own explicit scope. */
export function visibleThreadDraftKey(threadId: string): string {
  return threadDrafts.top(threadId) ?? threadDraftKey(threadId);
}

/** Inserts a citation tag into a draft's composer; false when no composer of that draft is mounted. */
export function insertCite(draftKey: string, citationId: string): boolean {
  const t = targets.top(draftKey);
  t?.insert(citationId);
  return t !== undefined;
}

/** Inserts a tag into a draft's composer at its caret; false when no composer of that draft is mounted. */
export function insertTagInto(draftKey: string, tag: PromptTag): boolean {
  const t = targets.top(draftKey);
  t?.insertTag(tag);
  return t !== undefined;
}

/** Back to the draft's prompt after a chip's comment was edited. */
export function focusCiteTarget(draftKey: string): void {
  targets.top(draftKey)?.focus();
}

/** What a thread's timeline offers the cite layer. */
export interface TimelineHandle {
  /** The scrolling list. */
  scroller: HTMLElement;
  /**
   * Brings the row with this key into view (scrolling only when it is not mounted and in
   * view already, clear of the composer over the list's bottom); false when no row has
   * that key (its turn is folded). `align` "start" always scrolls the row to just under
   * the list's top (the prompt rail's jump; the previous prompts' Show in thread).
   */
  showRow(key: string, align?: "center" | "start"): boolean;
  /** Stops following the bottom, before a scroll of the cite layer's own. */
  unpin(): void;
  /**
   * Opens what folds an item away (Ember's work row; a thread's folded turn, whose fold
   * never hides text but hides an answered question's row); false when nothing does. Unset:
   * nothing to open.
   */
  unfold?: ((itemId: string) => boolean) | undefined;
  /** The rows' keys, top to bottom (the find bar's match map places its ticks by them). */
  rowKeys(): readonly string[];
  /** The key of the row that shows an item, its own or the one it is drawn in (lib/threadTimeline rowHolding); undefined when none does. Unset: the row keyed by the item's id. */
  rowOf?: ((itemId: string) => string | undefined) | undefined;
  /** A row's top as an offset in the list (measured, else estimated); undefined for no such row. */
  rowStart(index: number): number | undefined;
  /** The index of the row at the list's top edge. */
  topRow(): number;
}

const timelines = registry<TimelineHandle>();

/**
 * The thread's timeline registers itself while mounted. Returns the unregister. A thread can
 * show in two bodies at once (its pane and an inline thread): the newest mounted one answers.
 */
export function registerTimeline(threadId: string, handle: TimelineHandle): () => void {
  return timelines.add(threadId, handle);
}

export function getTimeline(threadId: string): TimelineHandle | undefined {
  return timelines.top(threadId);
}
