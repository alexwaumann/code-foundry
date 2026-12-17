/**
 * When the daemon's word about a page changed, so every File tab showing it reads its grant
 * again (usePreviewGrant), which carries who owns the page and whether it is trusted
 * (docs/notes/page-ownership-gui.md, page-access-live.md). Three things count:
 *
 * - the daemon's page source (EventService, applyPageEvent): a page's new owner or trust,
 *   from any window, the CLI or a thread; a removed thread, which its pages lost as an owner;
 *   and on (re)connect, every page;
 * - a decision made in this window (changePageTrust), at once, before the event comes;
 * - a call the daemon refused because the page is not trusted any more (the bridge host's
 *   `onStale`, which reads that tab's grant again itself).
 */
import { create } from "zustand";
import type { PageAccessView, PageEventView } from "@/api/page";
import { runCommandForResult } from "./commands";

interface PageAnswersState {
  /** How many times each page (its resolved path) changed. */
  byPath: Readonly<Record<string, number>>;
  /** How many times each thread's pages lost it as an owner (it was removed). */
  byThread: Readonly<Record<string, number>>;
  /** How many times every page may have changed. */
  all: number;
}

export const usePageAnswers = create<PageAnswersState>()(() => ({ byPath: {}, byThread: {}, all: 0 }));

/**
 * The count a grant of the page at `path` owned by `owners` (none: no thread owns it) follows:
 * it grows whenever the daemon's word about that page may have changed.
 */
export function pageChanges(s: PageAnswersState, path: string, owners: readonly string[]): number {
  let n = s.all + (s.byPath[path] ?? 0);
  for (const o of owners) n += s.byThread[o] ?? 0;
  return n;
}

function bump(counts: Readonly<Record<string, number>>, keys: readonly string[]): Readonly<Record<string, number>> {
  const out = { ...counts };
  for (const k of keys) out[k] = (out[k] ?? 0) + 1;
  return out;
}

/** Counts a change of the page at `path`: every grant of it is read again. */
export function pageAnswered(path: string): void {
  usePageAnswers.setState((s) => ({ byPath: bump(s.byPath, [path]) }));
}

/** The daemon's page source: the pages it names, a removed thread's, or all, are read again. */
export function applyPageEvent(ev: PageEventView): void {
  usePageAnswers.setState((s) => ({
    all: ev.all ? s.all + 1 : s.all,
    byPath: ev.paths.length > 0 ? bump(s.byPath, ev.paths) : s.byPath,
    byThread: ev.removedThread ? bump(s.byThread, [ev.removedThread]) : s.byThread,
  }));
}

/** The user says that a page written for an earlier version works as it is (lib/outdatedPage.ts). */
export async function keepPageAsItIs(path: string): Promise<void> {
  if (await runCommandForResult("page.update.dismiss", { path }, { inView: true })) pageAnswered(path);
}

/** Submit only against the decision the user saw. A rejection triggers a
 * fresh grant, never a replay against the newer decision. */
export async function changePageTrust(access: PageAccessView, action: "trust" | "untrust"): Promise<boolean> {
  if (!access.trustRevision || !access.path) return false;
  const res = await runCommandForResult("page.trust.set", {
    path: access.path, revision: access.trustRevision, action,
  }, { inView: true });
  pageAnswered(access.path);
  return res !== null;
}
