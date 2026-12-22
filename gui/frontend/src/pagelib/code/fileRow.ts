/** What the row above each file of a diff says, and how it hears of it. */
import { createContext, type ReactNode } from "react";
import type { DiffFile } from "../Diff";
import { modeOf, type DiffEntry } from "./diffModels";

/** The row above each file: as tall as DiffBody tells the library. */
export const ROW_HEIGHT = 36;

const WORDS: Partial<Record<NonNullable<DiffFile["status"]>, string>> = { added: "added", untracked: "new", deleted: "deleted", renamed: "renamed", copied: "copied", "type-changed": "type changed", conflicted: "conflict" };

/** What a file's row says after its path: how it changed, and its mode unless that is said in place of its lines. */
export function wordsOf(entry: DiffEntry): string {
  const { file, drawn } = entry;
  // Who gives a file as its part of a patch need not give what that says already.
  const mode = modeOf(file) ?? modeOf({ baseMode: drawn?.diff.prevMode, headMode: drawn?.diff.mode });
  return [file.submodule && "submodule", !file.binary && file.status && WORDS[file.status], mode && noteOf(entry) !== `Mode ${mode}` && `mode ${mode}`].filter(Boolean).join(", ");
}

/** What a file has to say in place of its lines. Null: its lines. */
export function noteOf({ file, drawn }: DiffEntry): string | null {
  if (file.binary) return file.status === "added" || file.status === "untracked" ? "Binary file added" : file.status === "deleted" ? "Binary file deleted" : "Binary file";
  if (drawn) return drawn.note;
  if (file.error !== undefined) return "Cannot read this file";
  return "Loading…";
}

/** What is wrong with the lines that are shown, or why there are none. */
export function problemOf({ file, drawn }: DiffEntry, unread: string | undefined): string | null {
  if (unread !== undefined) return `The other lines cannot be read: ${unread}`;
  if (file.error !== undefined) return drawn ? `These lines may be old. The file cannot be read: ${file.error}` : file.error;
  if (drawn?.problem) return `Only a part of this could be read: ${drawn.problem}`;
  return file.truncated ? "Over 1 MiB: only the beginning of the file is compared" : null;
}

export interface Rows {
  entries: ReadonlyMap<string, DiffEntry>;
  folded: (entry: DiffEntry) => boolean;
  fold: (entry: DiffEntry) => void;
  /** Why the rest of a patch's file could not be read, by id. */
  unread: Readonly<Record<string, string>>;
  actions: ((file: DiffFile) => ReactNode) | undefined;
}
/** The rows are drawn out of the library's slots, so what they show comes this way. */
export const RowsContext = createContext<Rows | null>(null);
