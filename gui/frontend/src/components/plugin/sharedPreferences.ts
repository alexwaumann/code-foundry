/**
 * What the pages of one plugin surface share, whatever each of them shows (the SDK's
 * rememberShared): one set of values in the window, so that a change reaches every open page of
 * the surface at once, and one record that the daemon keeps.
 */
import { create } from "zustand";
import { pagePreferences } from "@/api/plugin";
import { failed, pageFailure } from "@/api/pageFailure";
import { errorMessage } from "@/api/stream";
import { notify } from "@/lib/notify";
import type { PageResult } from "@/pagelib/result";

export type SharedValues = Readonly<Record<string, unknown>>;

const NONE: SharedValues = {};
/** What the pages of a surface may share together, as JSON. */
export const SHARED_MAX_BYTES = 8 * 1024;

/** By surface: "<plugin>/<surface>". */
const useSharedStore = create<Readonly<Record<string, SharedValues>>>()(() => ({}));

interface Writes {
  /** Every change so far: an answer to a read that began before the last one is old. */
  count: number;
  busy: boolean;
  /** Changes the daemon has not been sent, merged. */
  next: SharedValues | null;
  /** Who waits to hear how those go. */
  told: ((result: PageResult<null>) => void)[];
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

/** useSharedPreferences outside React. */
export function sharedValuesOf(instance: string): SharedValues {
  return useSharedStore.getState()[surfaceOf(instance)] ?? NONE;
}

/** The size that values take against SHARED_MAX_BYTES. */
export function sharedBytes(values: SharedValues): number {
  return new TextEncoder().encode(JSON.stringify(values)).length;
}

/** Whether values are small enough for a surface to share (changeShared refuses more). */
export function sharedFits(values: SharedValues): boolean {
  return sharedBytes(values) <= SHARED_MAX_BYTES;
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
 * the page has a binding. Resolves once they are saved. "too-large" changes nothing. */
export function changeShared(instance: string, id: string | undefined, patch: SharedValues): Promise<PageResult<null>> {
  const surface = surfaceOf(instance);
  const values = { ...useSharedStore.getState()[surface], ...patch };
  const kept = Object.fromEntries(Object.entries(values).filter(([, value]) => value !== null));
  if (!sharedFits(kept)) return Promise.resolve(failed("too-large", "the values that the pages of a surface share take at most 8 KiB of JSON together"));
  useSharedStore.setState({ [surface]: kept });
  if (!id) return Promise.resolve(failed("unavailable", "this app keeps these values only for as long as it is open"));
  const w = writes.get(surface) ?? { count: 0, busy: false, next: null, told: [], by: { instance, id } };
  return new Promise(tell => {
    writes.set(surface, { ...w, count: w.count + 1, next: { ...w.next, ...patch }, told: [...w.told, tell], by: { instance, id } });
    if (!w.busy) void save(surface);
  });
}

/** One write at a time, each with all that changed meanwhile. */
async function save(surface: string): Promise<void> {
  for (;;) {
    const w = writes.get(surface);
    if (!w?.next) break;
    writes.set(surface, { ...w, busy: true, next: null, told: [] });
    const { instance, id } = w.by;
    let result: PageResult<null> = { ok: true, data: null };
    try {
      await pagePreferences(instance, id, { shared: JSON.stringify(w.next) });
    } catch (err) {
      result = pageFailure(err);
      notify({ level: "error", id: "page-write-" + surface, title: "Could not save plugin preferences", description: errorMessage(err) });
    }
    for (const tell of w.told) tell(result);
  }
  const w = writes.get(surface);
  if (w) writes.set(surface, { ...w, busy: false });
}
