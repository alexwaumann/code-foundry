import { useCallback, useEffect, useState } from "react";
import { inferFiles, viewableFiles, type InferredTarget } from "@/api/files";
import type { FinderSourceView } from "@/api/filesystem";

interface Lookup<T> {
  scope: string;
  path: string;
  listeners: Set<(result: T | undefined) => void>;
  load: (paths: string[]) => Promise<Map<string, T>>;
}

// Independent queues keep cold listings off the exact-path fast path. Group
// misses by the ordered checkouts, never by just the filename or thread.
function fileQueue<T>(ttl: (value: T | undefined) => number) {
  const cache = new Map<string, { value: T | undefined; until: number }>();
  const pending = new Map<string, Lookup<T>>();
  let running = false;

  async function drain() {
    while (pending.size) {
      const batch = new Map<string, Lookup<T>>();
      let first: Lookup<T> | undefined;
      for (const [key, item] of pending) {
        if (!item.listeners.size) {
          pending.delete(key);
          continue;
        }
        first ??= item;
        if (item.scope === first.scope) batch.set(key, item);
        if (batch.size === 64) break;
      }
      if (!first) break;
      const hits = await first.load(Array.from(batch.values(), (item) => item.path)).catch(() => new Map<string, T>());
      for (const [key, item] of batch) {
        const value = hits.get(item.path);
        cache.set(key, { value, until: Date.now() + ttl(value) });
        if (cache.size > 1024) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
        pending.delete(key);
        for (const notify of item.listeners) notify(value);
      }
    }
    running = false;
  }

  return function useLookup(path: string | null, scope: string, load: Lookup<T>["load"]): T | undefined {
    const key = scope + "\0" + (path ?? "");
    const [result, setResult] = useState<{ key: string; value: T | undefined }>();
    useEffect(() => {
      if (!path) return;
      const notify = (value: T | undefined) => {
        setResult((prev) => prev?.key === key && prev.value === value ? prev : { key, value });
      };
      const hit = cache.get(key);
      if (hit && hit.until > Date.now()) {
        notify(hit.value);
        return;
      }
      cache.delete(key);
      const item = pending.get(key) ?? { path, scope, load, listeners: new Set<typeof notify>() };
      pending.set(key, item);
      item.listeners.add(notify);
      if (!running) {
        running = true;
        queueMicrotask(() => void drain());
      }
      return () => { item.listeners.delete(notify); };
    }, [key, path, scope, load]);
    return result?.key === key ? result.value : undefined;
  };
}

type Probe = true | "missing";
const useProbe = fileQueue<Probe>((hit) => hit === true ? 30_000 : 2_000);
const useFallback = fileQueue<InferredTarget[]>((hits) => hits?.length ? 5_000 : 2_000);

async function probe(paths: string[]) {
  const result = await viewableFiles(paths);
  const hits = new Map<string, Probe>();
  for (const path of result.paths) hits.set(path, true);
  for (const path of result.missing) hits.set(path, "missing");
  return hits;
}

export function useViewableFile(path: string | null) {
  return useProbe(path, "", probe);
}

export function useInferredFiles(path: string, sources: FinderSourceView[]) {
  const scope = JSON.stringify(sources);
  const load = useCallback(async (paths: string[]) => {
    const results = await inferFiles(sources, paths);
    return new Map(results.map((r) => [r.path, r.matches]));
  }, [sources]);
  return useFallback(sources.length ? path : null, scope, load);
}
