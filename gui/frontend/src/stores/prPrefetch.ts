import { useEffect, useMemo, type PointerEvent } from "react";
import { pageFailure } from "@/api/pageFailure";
import { prefetchResource } from "@/api/plugin";
import { threadOfTarget, type TabTarget } from "@/shell/host";
import { pullRequestDetailResource, usePollStore } from "./gh";
import { getViewChoice, pageSurface } from "./pluginViews";
import { preloadFor } from "@/components/page/pagePreload";
import { afterDwell, prefetchBackedOff, resetPrefetch as resetLimits, startPrefetch } from "./prefetch";

/**
 * Warms a pull request's detail while the pointer or the keyboard cursor rests on its row, or at
 * once when the pointer presses it, so the click finds it read, within the limits of every
 * prefetch (prefetch.ts). Only the row last
 * rested on counts (a sweep cancels as it goes), and a scroll cancels what the pointer armed.
 * The click itself reads as it always did: nothing here is needed for it to work.
 */

/** What these read, as pages name it: they share its limits. */
const DETAIL = "pr.get";

/** How long the daemon's read ahead may take; it keeps the answer for the next page (prefetchKept). */
const PAGE_PREFETCH_MS = 15_000;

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

/**
 * pr.get as the page of a plugin that draws the tab opened at `opens` asks for it: the pull
 * request, and the tab's thread, which the daemon keys the read by (its work is that thread's).
 */
function pageRead(key: string, opens: TabTarget): { argsJson: string; thread: string } {
  const i = key.lastIndexOf("#");
  return { argsJson: JSON.stringify({ repo: key.slice(0, i), number: Number(key.slice(i + 1)) }), thread: threadOfTarget(opens) };
}

async function readOwn(key: string): Promise<void> {
  await pullRequestDetailResource.readOnce(key);
  const error = pullRequestDetailResource.store.getState().entries[key]?.error;
  if (error) throw new Error(error);
}

async function readForPage({ argsJson, thread }: { argsJson: string; thread: string }): Promise<void> {
  try {
    await prefetchResource(DETAIL, argsJson, thread, AbortSignal.timeout(PAGE_PREFETCH_MS));
  } catch (err) {
    // A pull request that is gone, or not to be seen, says nothing of the next one.
    if (pageFailure(err).code !== "not-found") throw err;
  }
}

/**
 * Reads key's detail into this window's resource, which the app's own view of the tab reads. With
 * `opens`, where a click opens its tab, and a plugin's page drawing pull request tabs (the one chosen,
 * or the view's built-in), the daemon also reads it ahead for that page, which reads the daemon's and
 * not this window's.
 */
function prefetch(key: string, opens?: TabTarget): void {
  if (prefetchHeld()) return;
  const entry = pullRequestDetailResource.store.getState().entries[key];
  const own = !entry?.data && !entry?.loading;
  const page = opens !== undefined && pageSurface(getViewChoice("pr")) ? pageRead(key, opens) : null;
  if (!own && !page) return;
  startPrefetch(DETAIL, page ? `${key} ${page.thread}` : key, async () => {
    await Promise.all([own && readOwn(key), page && readForPage(page)]);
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

/** Starts key's dwell, replacing any other. `opens`: where a click opens the pull request's tab. */
export function armPrefetch(key: string, el: Element | null = null, opens: TabTarget = "current"): void {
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
      prefetch(key, opens);
    }),
  };
}

/** The pointer pressed key's row, the surest sign of what opens next: it is read now, with no dwell. */
export function pressPrefetch(key: string, opens: TabTarget = "current"): void {
  disarmPrefetch(key);
  // Its tab's page document loads now (pagePreload.ts), with the read its page makes.
  preloadFor(DETAIL, pageRead(key, opens).argsJson);
  prefetch(key, opens);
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

/**
 * A pull request row's pointer handlers (key: pullRequestKey; null: none yet; opens: where its
 * click opens the tab). A row that unmounts under the pointer ends its dwell.
 */
export function usePrPrefetch(key: string | null, opens: TabTarget = "current") {
  useEffect(
    () => () => {
      if (key !== null) disarmPrefetch(key);
    },
    [key],
  );
  return useMemo(
    () => ({
      onPointerEnter: (e: PointerEvent<HTMLElement>) => {
        if (key !== null) armPrefetch(key, e.currentTarget, opens);
      },
      onPointerLeave: () => {
        if (key !== null) disarmPrefetch(key);
      },
      onPointerDown: () => {
        if (key !== null) pressPrefetch(key, opens);
      },
    }),
    [key, opens],
  );
}
