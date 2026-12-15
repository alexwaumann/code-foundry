import { useEffect, useMemo, type PointerEvent } from "react";
import { pullRequestDetailResource, usePollStore } from "./gh";
import { afterDwell, prefetchBackedOff, resetPrefetch as resetLimits, startPrefetch } from "./prefetch";

/**
 * Warms a pull request's detail while the pointer or the keyboard cursor rests on its row, so
 * the click finds it read, within the limits of every prefetch (prefetch.ts). Only the row last
 * rested on counts (a sweep cancels as it goes), and a scroll cancels what the pointer armed.
 * The click itself reads as it always did: nothing here is needed for it to work.
 */

/** What these read, as pages name it: they share its limits. */
const DETAIL = "pr.detail";

/** el: the row under the pointer, which a scroll cancels; null: the keyboard's cursor, which scrolls its row into view. */
let armed: { key: string; el: Element | null; end: () => void } | null = null;
let listening = false;

function disarm(): void {
  armed?.end();
  armed = null;
}

/** Rows passing under a still pointer enter it one after another; none of them is a dwell. */
function onScroll(e: Event): void {
  if (armed?.el && e.target instanceof Node && e.target.contains(armed.el)) disarm();
}

/** The poll failing means a rate limit, a pause or no network: reads would fail or spend what is left. */
export function prefetchHeld(): boolean {
  return usePollStore.getState().lastError !== "" || prefetchBackedOff(DETAIL);
}

function prefetch(key: string): void {
  const entry = pullRequestDetailResource.store.getState().entries[key];
  if (entry?.data || entry?.loading || prefetchHeld()) return;
  startPrefetch(DETAIL, key, async () => {
    await pullRequestDetailResource.readOnce(key);
    const error = pullRequestDetailResource.store.getState().entries[key]?.error;
    if (error) throw new Error(error);
  });
}

/**
 * Reads key's detail now, with no dwell but within the same caps and backoff: for a picker
 * row naming a pull request nothing has read (a linked one with no title,
 * stores/knownPrs.ts). Nothing when the detail is read or on its way.
 */
export function prefetchPullRequest(key: string): void {
  prefetch(key);
}

/** Starts key's dwell, replacing any other. */
export function armPrefetch(key: string, el: Element | null = null): void {
  disarm();
  if (!listening) {
    listening = true;
    document.addEventListener("scroll", onScroll, { capture: true, passive: true });
  }
  armed = {
    key,
    el,
    end: afterDwell(() => {
      armed = null;
      prefetch(key);
    }),
  };
}

/** Ends key's dwell, if it is the one running. */
export function disarmPrefetch(key: string): void {
  if (armed?.key === key) disarm();
}

/** Tests: forgets the counts and the backoff. */
export function resetPrefetch(): void {
  disarm();
  resetLimits();
}

/** A pull request row's pointer handlers (key: pullRequestKey; null: none yet). A row that unmounts under the pointer ends its dwell. */
export function usePrPrefetch(key: string | null) {
  useEffect(
    () => () => {
      if (key !== null) disarmPrefetch(key);
    },
    [key],
  );
  return useMemo(
    () => ({
      onPointerEnter: (e: PointerEvent<HTMLElement>) => {
        if (key !== null) armPrefetch(key, e.currentTarget);
      },
      onPointerLeave: () => {
        if (key !== null) disarmPrefetch(key);
      },
    }),
    [key],
  );
}
