import type { ThreadItemView } from "@/api/thread";
import { parseUserMessage, promptCopyText } from "./userMessage";
import { isRecord } from "@/stores/persisted";

export const memoryKinds = {
  personal: "Personal",
  project: "Project",
  working: "Working",
  historical: "Historical",
};

export type MemoryKind = keyof typeof memoryKinds;
export const kinds = Object.keys(memoryKinds) as MemoryKind[];

export interface EmberMemoryEntry {
  id: string;
  text: string;
  kind: MemoryKind;
  project?: string;
  date?: string;
  source?: string;
}

export function validEntry(value: unknown): value is EmberMemoryEntry {
  return isRecord(value)
    && typeof value.id === "string" && !!value.id
    && typeof value.text === "string"
    && kinds.some((kind) => value.kind === kind)
    && [value.source, value.date, value.project].every((field) => field === undefined || typeof field === "string");
}

/** No entries and no usable reply are two different states in the panel. */
export function readMemories(json: string): EmberMemoryEntry[] | null {
  try {
    const result: unknown = JSON.parse(json);
    if (isRecord(result) && Array.isArray(result.entries) && result.entries.every(validEntry)) return result.entries;
  } catch {
    // The daemon did not return a memory list.
  }
  return null;
}

/** Keep the item reference instead of another copy of the original message in memory. */
const SOURCE_PREFIX = "Ember chat · ";

export function promptDraft(id: string, text: string): EmberMemoryEntry {
  return { id: "", kind: "personal", text, source: SOURCE_PREFIX + id };
}

export function memorySources(items: readonly ThreadItemView[]) {
  const sources = new Map<string, string>();
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i];
    if (it?.kind !== "user" || it.wake || it.from || it.parentToolUseId || it.delivery === "unsent" || it.delivery === "queued") continue;
    const text = promptCopyText(parseUserMessage(it.text, it.composerText, it.attachments)).trim();
    if (text) sources.set(SOURCE_PREFIX + it.id, text);
  }
  return sources;
}

export function sourceText(source: string, sources: ReadonlyMap<string, string>): string {
  return sources.get(source) ?? (source.startsWith(SOURCE_PREFIX) ? "Message unavailable in this chat" : source);
}

export function memoryArgs(entry: EmberMemoryEntry, edit: boolean): Record<string, string> {
  const args: Record<string, string> = { text: entry.text.trim(), kind: entry.kind };
  if (entry.project?.trim()) args.project = entry.project.trim();
  if (edit) args.id = entry.id;
  else if (entry.source) args.source = entry.source;
  return args;
}
