/**
 * Where a pull request's tasks go, for the thread that asks (api/prWork.ts): one watch of pr.get's
 * work per pull request and thread, held while something shows it. Until the daemon answers for a
 * thread, the last answer for that pull request stands, so that a task button does not flicker
 * when the selection moves.
 */
import { useEffect } from "react";
import { create } from "zustand";
import { invalidateOnTransportError } from "@/api/endpoint";
import { watchPrWork, type PrWorkView } from "@/api/prWork";
import { runStream } from "@/api/stream";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { pullRequestKey } from "./gh";

interface PrWorkSlice {
  /** workKey → the daemon's answer. */
  byKey: Readonly<Record<string, PrWorkView>>;
  /** pullRequestKey → the latest answer for any thread. */
  last: Readonly<Record<string, PrWorkView>>;
}

export const usePrWorkStore = create<PrWorkSlice>()(() => ({ byKey: {}, last: {} }));

const SEP = "\u0000";

/** The key of the answer for ref and the thread that asks ("" for none). */
export const workKey = (ref: PrRef, thread: string): string => `${pullRequestKey(ref.slug, ref.number)}${SEP}${thread}`;

const holds = new Map<string, { n: number; stop: () => void }>();

function hold(ref: PrRef, thread: string): () => void {
  const key = workKey(ref, thread);
  const pr = pullRequestKey(ref.slug, ref.number);
  const held = holds.get(key);
  if (held) held.n++;
  else {
    const stop = runStream<PrWorkView>({
      open: (signal) => watchPrWork(ref, thread, signal),
      onEvent: (w) => {
        usePrWorkStore.setState((s) => ({ byKey: { ...s.byKey, [key]: w }, last: { ...s.last, [pr]: w } }));
      },
      onError: invalidateOnTransportError,
    });
    holds.set(key, { n: 1, stop });
  }
  return () => {
    // After StrictMode's second mount, which would otherwise stop and start the stream.
    queueMicrotask(() => {
      const h = holds.get(key);
      if (!h || --h.n > 0) return;
      h.stop();
      holds.delete(key);
      // This thread's answer goes with its watch. The pull request's last one stays for the
      // thread that is asked about next, and goes when nothing shows the pull request.
      const shown = [...holds.keys()].some((k) => k.startsWith(pr + SEP));
      usePrWorkStore.setState((s) => {
        const { [key]: _gone, ...byKey } = s.byKey;
        if (shown) return { byKey };
        const { [pr]: _last, ...last } = s.last;
        return { byKey, last };
      });
    });
  };
}

/**
 * Where ref's tasks go for the thread that asks (null for none): the daemon's answer for it, else
 * the last one for ref while that loads; null before any. `exact` leaves the last one out, for
 * what chooses from the answer: another thread's names other places.
 */
export function usePrWork(ref: PrRef, thread: string | null, exact = false): PrWorkView | null {
  const asks = thread ?? "";
  const { slug, number } = ref;
  useEffect(() => hold({ slug, number }, asks), [slug, number, asks]);
  const key = workKey(ref, asks);
  const pr = pullRequestKey(ref.slug, ref.number);
  return usePrWorkStore((s) => s.byKey[key] ?? (exact ? null : s.last[pr]) ?? null);
}
