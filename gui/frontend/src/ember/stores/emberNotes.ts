/**
 * What the user typed in Ember's dialogs and has not sent: memories being written, and notes on a
 * result under Review. The dialogs close on Escape and on a click beside them, so the text lives
 * here, across those and a visit to another thread, until it is saved, sent or cancelled. In
 * memory only; a reset of Ember forgets it (ember/stores/emberReset.ts).
 */
import { create } from "zustand";
import type { EmberMemoryEntry } from "@/ember/lib/emberMemory";

/** `base` is what the editor opened with, `entry` what it holds now. */
export interface MemoryDraft {
  base: EmberMemoryEntry;
  entry: EmberMemoryEntry;
}

export interface ReviewDraft {
  action: "comment" | "changes";
  note: string;
}

interface EmberNotes {
  /** Unfinished memories, the latest edited last. */
  memories: readonly MemoryDraft[];
  /** Unsent review notes by task id: a revised result keeps the note. */
  reviews: Readonly<Record<string, ReviewDraft | undefined>>;
}

const EMPTY: EmberNotes = { memories: [], reviews: {} };

export const useEmberNotesStore = create<EmberNotes>()(() => EMPTY);

/** One editor: a saved memory's, a chat message's, or the blank one. */
const same = (a: EmberMemoryEntry, b: EmberMemoryEntry) => a.id === b.id && (a.id !== "" || a.source === b.source);

export function memoryDraft(base: EmberMemoryEntry): MemoryDraft | undefined {
  return useEmberNotesStore.getState().memories.find((d) => same(d.base, base));
}

/** The memory to go back to when the drawer opens again. */
export function latestMemoryDraft(): MemoryDraft | undefined {
  return useEmberNotesStore.getState().memories.at(-1);
}

/** Keeps what the editor of `base` holds; without an entry, forgets it. */
export function keepMemoryDraft(base: EmberMemoryEntry, entry?: EmberMemoryEntry): void {
  useEmberNotesStore.setState((s) => ({ memories: [...s.memories.filter((d) => !same(d.base, base)), ...(entry ? [{ base, entry }] : [])] }));
}

export function keepReviewDraft(taskId: string, draft?: ReviewDraft): void {
  useEmberNotesStore.setState((s) => ({ reviews: { ...s.reviews, [taskId]: draft } }));
}

export function forgetEmberNotes(): void {
  useEmberNotesStore.setState(EMPTY);
}
