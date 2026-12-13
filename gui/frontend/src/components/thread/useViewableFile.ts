import { useEffect, useState } from "react";
import { viewableFiles } from "@/api/files";

// Coalesce mounted rows and streaming repeats by resolved path, independent of line.
// Keep one batch in flight and bound the cache across virtualized scrollback.
const cache = new Map<string, { ok: boolean; until: number }>();
const pending = new Map<string, Set<(ok: boolean) => void>>();
let running = false;

async function drain() {
  while (pending.size) {
    const paths: string[] = [];
    for (const path of pending.keys()) {
      if (pending.get(path)?.size) paths.push(path);
      else pending.delete(path);
      if (paths.length === 64) break;
    }
    if (!paths.length) break;
    const hits = await viewableFiles(paths).then((files) => new Set(files), () => new Set<string>());
    for (const path of paths) {
      const ok = hits.has(path);
      cache.set(path, { ok, until: Date.now() + (ok ? 30_000 : 2_000) });
      if (cache.size > 1024) {
        const oldest = cache.keys().next().value;
        if (oldest !== undefined) cache.delete(oldest);
      }
      const listeners = pending.get(path);
      pending.delete(path);
      listeners?.forEach((notify) => { notify(ok); });
    }
  }
  running = false;
}

export function useViewableFile(path: string | null): boolean {
  const [verified, setVerified] = useState<string | null>(null);
  useEffect(() => {
    if (!path) return;
    const notify = (ok: boolean) => { setVerified(ok ? path : null); };
    const hit = cache.get(path);
    if (hit && hit.until > Date.now()) {
      notify(hit.ok);
      return;
    }
    cache.delete(path);
    const listeners = pending.get(path) ?? new Set<(ok: boolean) => void>();
    pending.set(path, listeners);
    listeners.add(notify);
    if (!running) {
      running = true;
      queueMicrotask(() => void drain());
    }
    return () => { listeners.delete(notify); };
  }, [path]);
  return path !== null && path === verified;
}
