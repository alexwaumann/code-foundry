import { useEffect } from "react";
import { create, type StoreApi, type UseBoundStore } from "zustand";
import { invalidateOnTransportError } from "@/api/endpoint";
import { errorMessage, isAbort } from "@/api/stream";

/** One cached unary read. `data` survives errors (shown stale with the error). */
export interface ResourceEntry<V> {
  data: V | null;
  error: string | null;
  loading: boolean;
}

export interface Resource<V, In = V> {
  /** Entries by key. Subscribe with a narrow selector (one key). */
  store: UseBoundStore<StoreApi<{ entries: Readonly<Record<string, ResourceEntry<V>>> }>>;
  /** Declares interest in key: fetches now if first, re-fetches on invalidate. Returns release. */
  watch: (key: string) => () => void;
  /**
   * Reads key with nobody showing it: a watch held until that read ends, so abortOnRelease
   * leaves it alone. Resolves then, whatever the outcome; at once when key is watched and idle.
   */
  readOnce: (key: string) => Promise<void>;
  /** Re-fetches key (or every key matching pred) if anything is watching it. */
  invalidate: (keyOrPred: string | ((key: string) => boolean)) => void;
  /**
   * Writes key's entry from a read made outside the resource (a refresh): its data, or an
   * error that keeps the data. A fetch of key in flight is superseded; its result is dropped.
   */
  set: (key: string, value: { data: In } | { error: string }) => void;
  /** Keys currently watched (tests, diagnostics). */
  watched: () => string[];
}

interface ResourceOptions {
  keepAliveMs?: number;
  abortOnRelease?: boolean;
  maxIdle?: number;
}

/**
 * Interest-counted cache for daemon unary reads that change on events: a component
 * watches the key it shows, events invalidate keys, and only watched keys are fetched.
 * One fetch per key at a time; an invalidation during a fetch schedules one more.
 * `keepAliveMs` re-fetches watched keys periodically (renews daemon-side watches that
 * lapse without calls, e.g. GetBranchPullRequests and GetWorktreeDetail).
 * `abortOnRelease` aborts a key's fetch when its last watcher lets go (a search the user
 * typed past); the entry keeps its data and stops loading.
 * `maxIdle` drops the entries watched longest ago beyond that many nobody watches.
 * `keep` makes what an entry holds of what was read (a pull request list: its keys, the rows
 * going to the one store of them). It runs in the same tick as the entry is written.
 */
export function createResource<In, V>(fetcher: (key: string, signal: AbortSignal) => Promise<In>, opts: ResourceOptions & { keep: (key: string, data: In) => V }): Resource<V, In>;
export function createResource<V>(fetcher: (key: string, signal: AbortSignal) => Promise<V>, opts?: ResourceOptions): Resource<V>;
export function createResource<In, V>(fetcher: (key: string, signal: AbortSignal) => Promise<In>, opts: ResourceOptions & { keep?: (key: string, data: In) => V } = {}): Resource<V, In> {
  // Without `keep` V is In (the overloads).
  const keep = opts.keep ?? ((_key: string, data: In) => data as unknown as V);
  const store = create<{ entries: Readonly<Record<string, ResourceEntry<V>>> }>()(() => ({ entries: {} }));
  const interest = new Map<string, number>();
  const inflight = new Map<string, AbortController>();
  /** How each read in flight ends: readOnce holds its watch until then. */
  const reads = new Map<string, Promise<void>>();
  const rerun = new Set<string>();
  const timers = new Map<string, ReturnType<typeof setInterval>>();
  /** Bumped by set: a fetch that started before a set must not overwrite it. */
  const gens = new Map<string, number>();
  /** Keys with an entry that nobody watches, the one let go of longest ago first. */
  const idle = new Set<string>();

  const patch = (key: string, p: Partial<ResourceEntry<V>>) => {
    store.setState((s) => {
      const prev = s.entries[key] ?? { data: null, error: null, loading: false };
      return { entries: { ...s.entries, [key]: { ...prev, ...p } } };
    });
    if (!interest.has(key)) idle.add(key);
  };

  /** Drops the idle entries beyond maxIdle. One still being read goes when it has landed. */
  const trim = () => {
    let over = idle.size - (opts.maxIdle ?? Infinity);
    const drop = new Set<string>();
    for (const key of idle) {
      if (over <= 0) break;
      if (inflight.has(key)) continue;
      drop.add(key);
      over--;
    }
    if (drop.size === 0) return;
    for (const key of drop) {
      idle.delete(key);
      gens.delete(key);
    }
    store.setState((s) => ({ entries: Object.fromEntries(Object.entries(s.entries).filter(([key]) => !drop.has(key))) }));
  };

  const run = (key: string): void => {
    if (inflight.has(key)) {
      rerun.add(key);
      return;
    }
    const ctl = new AbortController();
    inflight.set(key, ctl);
    const gen = gens.get(key) ?? 0;
    const current = () => (gens.get(key) ?? 0) === gen;
    patch(key, { loading: true });
    const read = fetcher(key, ctl.signal)
      .then((data) => {
        patch(key, current() ? { data: keep(key, data), error: null, loading: false } : { loading: false });
      })
      .catch((err: unknown) => {
        if (ctl.signal.aborted || isAbort(err)) {
          if (ctl.signal.aborted) patch(key, { loading: false });
          return;
        }
        invalidateOnTransportError(err);
        patch(key, current() ? { error: errorMessage(err), loading: false } : { loading: false });
      })
      .finally(() => {
        inflight.delete(key);
        reads.delete(key);
        if (rerun.delete(key) && interest.has(key)) run(key);
        trim();
      });
    reads.set(key, read);
  };

  const watch = (key: string): (() => void) => {
    const n = (interest.get(key) ?? 0) + 1;
    interest.set(key, n);
    if (n === 1) {
      idle.delete(key);
      run(key);
      if (opts.keepAliveMs) timers.set(key, setInterval(() => {
        run(key);
      }, opts.keepAliveMs));
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (interest.get(key) ?? 1) - 1;
      if (left > 0) {
        interest.set(key, left);
        return;
      }
      interest.delete(key);
      clearInterval(timers.get(key));
      timers.delete(key);
      if (opts.abortOnRelease) {
        rerun.delete(key);
        inflight.get(key)?.abort();
      }
      idle.add(key);
      trim();
    };
  };

  return {
    store,
    watch,
    readOnce: (key) => {
      const release = watch(key);
      return (reads.get(key) ?? Promise.resolve()).finally(release);
    },
    invalidate: (keyOrPred) => {
      for (const key of interest.keys()) {
        if (typeof keyOrPred === "string" ? key === keyOrPred : keyOrPred(key)) run(key);
      }
    },
    watched: () => [...interest.keys()],
    set: (key, value) => {
      gens.set(key, (gens.get(key) ?? 0) + 1);
      patch(key, "data" in value ? { data: keep(key, value.data), error: null, loading: false } : { error: value.error, loading: false });
      trim();
    },
  };
}

/** Watches key while mounted (null watches nothing) and returns its entry. */
export function useResource<V, In>(r: Resource<V, In>, key: string | null): ResourceEntry<V> | undefined {
  useEffect(() => (key === null ? undefined : r.watch(key)), [r, key]);
  return r.store((s) => (key === null ? undefined : s.entries[key]));
}
