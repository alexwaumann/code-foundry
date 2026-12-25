/**
 * The app memory: the user's standing preferences about Code Foundry and how the model
 * behaves in it, which every thread's system prompt carries. memory.list reads it, the
 * EventService memory source carries each change; remembering and forgetting are the
 * memory.* commands. The only file that uses the generated memory types.
 */
import type { MemoryEntry, MemoryEvent, MemorySnapshot } from "@/gen/codefoundry/v1/memory_pb";
import type { AppMemory } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { isNotFound } from "./errors";
import { read } from "./reads";
import { ms } from "./timestamp";

/** Who added an entry: a thread (and its name then), or the user. */
export type MemoryOriginView =
  | { kind: "thread"; threadId: string; threadName: string }
  | { kind: "user" };

/** One remembered preference. */
export interface MemoryEntryView {
  /** Its file in the memory directory: stable while the text is, so a list keys on it. */
  file: string;
  /** Its id (the file name without ".md"): `memory remove --id` takes it and refuses once it is gone. */
  id: string;
  /** The number `memory list` prints and `memory remove` takes. */
  index: number;
  text: string;
  /** When it was added (ms); null when unknown (a file added by hand). */
  createdMs: number | null;
  origin: MemoryOriginView;
  /** Whether threads get it: false past the caps or too long (an import, a hand edit). */
  injected: boolean;
  /** Why threads do not get it; "" when they do. */
  leftOut: MemoryLeftOut;
}

/** Why threads do not get an entry: longer than maxEntryChars, past maxEntries, past maxBytes; "" when they do. */
export type MemoryLeftOut = "" | "too_long" | "entries" | "bytes";

function toLeftOut(s: string): MemoryLeftOut {
  return s === "too_long" || s === "entries" || s === "bytes" ? s : "";
}

/** The whole memory, with its caps. */
export interface MemorySnapshotView {
  entries: MemoryEntryView[];
  /** How many entries threads get and their size in the prompt (maxBytes caps it). */
  injected: number;
  injectedBytes: number;
  maxEntries: number;
  maxBytes: number;
  maxEntryChars: number;
  dir: string;
  /** Why the last read failed ("" when it did not); entries are the last good read's. */
  error: string;
}

/** The EventService memory source's event: the whole memory, on connect and per change. */
export interface MemoryEventView {
  snapshot: MemorySnapshotView;
}

function toEntry(e: MemoryEntry): MemoryEntryView {
  return {
    file: e.file,
    id: e.id || e.file.replace(/\.md$/i, ""),
    index: e.index,
    text: e.text,
    createdMs: ms(e.created),
    origin: e.threadId ? { kind: "thread", threadId: e.threadId, threadName: e.threadName } : { kind: "user" },
    injected: e.injected,
    leftOut: toLeftOut(e.leftOut),
  };
}

export function toMemorySnapshotView(m: MemorySnapshot | undefined): MemorySnapshotView {
  return {
    entries: (m?.entries ?? []).map(toEntry),
    injected: m?.injected ?? 0,
    injectedBytes: m?.injectedBytes ?? 0,
    maxEntries: m?.maxEntries ?? 0,
    maxBytes: m?.maxBytes ?? 0,
    maxEntryChars: m?.maxEntryChars ?? 0,
    dir: m?.dir ?? "",
    error: m?.error ?? "",
  };
}

export function toMemoryEventView(ev: MemoryEvent): MemoryEventView {
  return { snapshot: toMemorySnapshotView(ev.snapshot) };
}

/**
 * A `memory.remove --id` refused because the entry is gone (NotFound): its file was
 * removed or renamed since the list was shown.
 */
export function isMemoryEntryGone(err: unknown): boolean {
  return isNotFound(err);
}

/** memory.list as the view has it, the same as the events' snapshot. */
function fromRead(m: AppMemory): MemorySnapshotView {
  return {
    entries: m.items.map((e) => ({
      file: e.file,
      id: e.id,
      index: e.index,
      text: e.text,
      createdMs: e.createdAt ? Date.parse(e.createdAt) : null,
      origin: e.threadId ? { kind: "thread", threadId: e.threadId, threadName: e.threadName ?? "" } : { kind: "user" },
      injected: e.injected,
      leftOut: toLeftOut(e.leftOut === "too-long" ? "too_long" : (e.leftOut ?? "")),
    })),
    injected: m.injected,
    injectedBytes: m.injectedBytes,
    maxEntries: m.maxEntries,
    maxBytes: m.maxBytes,
    maxEntryChars: m.maxEntryChars,
    dir: m.dir,
    error: m.error ?? "",
  };
}

/** Reads the memory now (a hand edit since the last read included). */
export async function getMemory(conn?: DaemonConnection): Promise<MemorySnapshotView> {
  return fromRead(await read("memory.list", {}, { conn }));
}
