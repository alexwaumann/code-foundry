/**
 * What the pages of one plugin surface share, whatever each of them shows (the SDK's
 * rememberShared): one set of values in the window, so that a change reaches every open page of
 * the surface at once, and one record that the daemon keeps.
 */
import { create } from "zustand";
import { pagePreferences } from "@/api/plugin";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";

export type SharedValues = Readonly<Record<string, unknown>>;

const NONE: SharedValues = {};
const MAX_BYTES = 8 * 1024;

/** By surface: "<plugin>/<surface>". */
const useSharedStore = create<Readonly<Record<string, SharedValues>>>()(() => ({}));

interface Writes {
  /** Every change so far: an answer to a read that began before the last one is old. */
  count: number;
  busy: boolean;
  /** Changes the daemon has not been sent, merged. */
  next: SharedValues | null;
  /** The page that made the last one, whose binding the daemon still knows. */
  by: { instance: string; id: string };
}
const writes = new Map<string, Writes>();

/** The surface of an instance key, "<plugin>/<surface>/<scope id>". */
export function surfaceOf(instance: string): string {
  return instance.split("/", 2).join("/");
}

export function useSharedPreferences(instance: string): SharedValues {
  return useSharedStore((s) => s[surfaceOf(instance)] ?? NONE);
}

/** Starts a read of the daemon's record. The result takes its answer, unless this window has changed the values since. */
export function readingShared(instance: string): (json: string) => void {
  const surface = surfaceOf(instance);
  const before = writes.get(surface);
  const stale = before?.busy === true;
  const count = before?.count ?? 0;
  return (json) => {
    if (stale || (writes.get(surface)?.count ?? 0) !== count) return;
    useSharedStore.setState({ [surface]: json ? (JSON.parse(json) as SharedValues) : NONE });
  };
}

/** Changes the values that patch names (null removes one) in every open page, and saves them when
 * the page has a binding. False when they would be too large together, which changes nothing. */
export function changeShared(instance: string, id: string | undefined, patch: SharedValues): boolean {
  const surface = surfaceOf(instance);
  const values = { ...useSharedStore.getState()[surface], ...patch };
  const kept = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  if (new TextEncoder().encode(JSON.stringify(kept)).length > MAX_BYTES) return false;
  useSharedStore.setState({ [surface]: kept });
  if (!id) return true;
  const w = writes.get(surface) ?? { count: 0, busy: false, next: null, by: { instance, id } };
  writes.set(surface, { ...w, count: w.count + 1, next: { ...w.next, ...patch }, by: { instance, id } });
  if (!w.busy) void save(surface);
  return true;
}

/** One write at a time, each with all that changed meanwhile. */
async function save(surface: string): Promise<void> {
  for (;;) {
    const w = writes.get(surface);
    if (!w?.next) break;
    writes.set(surface, { ...w, busy: true, next: null });
    const { instance, id } = w.by;
    try {
      await pagePreferences(instance, id, { shared: JSON.stringify(w.next) });
    } catch (err) {
      notify({ level: "error", id: "page-write-" + surface, title: "Could not save plugin preferences", description: errorMessage(err) });
    }
  }
  const w = writes.get(surface);
  if (w) writes.set(surface, { ...w, busy: false });
}
