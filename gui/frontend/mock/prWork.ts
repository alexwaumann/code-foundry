/**
 * Where a task about a pull request goes (internal/command/prwork.go): pr.get's work for the thread
 * that asks, and where pr.task sends a task without --thread or --new. Only the user's own threads
 * that link the pull request are candidates (the sidebar's, and Ember's), and the thread whose agent
 * asks never is.
 *
 * A task that pushes goes to the thread that asks when it is one of them, archived or not, else to a
 * new thread; the others that link it, archived ones left out, are the other places, the most
 * recently active first. A review goes to a review thread (a link of pr.task review, not archived):
 * one handed this head is opened and sent nothing; else the one handed a review most recently; else
 * a new thread, whatever asks.
 */
import type { Work, WorkPlace, WorkRoute } from "../src/pagelib/operations";

/** A thread as the rule reads it: its fields that say whose it is, and its links. */
export interface WorkThreadSource {
  id: string;
  createdBy: string;
  owner: string;
  /** A resident's name ("ember" for Ember's); "" for another thread. */
  resident: string;
  archived: boolean;
  /** Its last activity, else its creation, epoch ms; 0 when neither is known. */
  activity: number;
  links: readonly { slug: string; number: number; review?: { headSha: string; at: number } | undefined }[];
}

/** PRWorkThread. */
interface WorkThread {
  id: string;
  archived: boolean;
  activity: number;
  user: boolean;
  review: boolean;
  reviewHead: string;
  reviewedAt: number;
}

/** userThread: Ember's, or one with no owner, no resident and no creator that still exists. */
function userThread(t: WorkThreadSource, exists: (id: string) => boolean): boolean {
  if (t.resident) return t.resident === "ember";
  return t.owner === "" && (t.createdBy === "" || !exists(t.createdBy));
}

/** PRWorkThreads: the threads that link slug#n under one of slugs, a review link first, the latest of them. */
export function workThreads(threads: readonly WorkThreadSource[], slugs: readonly string[], n: number): WorkThread[] {
  const want = new Set(slugs.filter(Boolean).map((s) => s.toLowerCase()));
  const ids = new Set(threads.map((t) => t.id));
  const out: WorkThread[] = [];
  for (const t of threads) {
    const links = t.links.filter((l) => l.number === n && want.has(l.slug.toLowerCase()));
    if (links.length === 0) continue;
    const reviews = links.filter((l) => l.review).sort((a, b) => (b.review?.at ?? 0) - (a.review?.at ?? 0));
    const review = reviews[0]?.review;
    out.push({
      id: t.id, archived: t.archived, activity: t.activity, user: userThread(t, (id) => ids.has(id)),
      review: review !== undefined, reviewHead: review?.headSha.trim() ?? "", reviewedAt: review?.at ?? 0,
    });
  }
  return out;
}

const sameSha = (a: string, b: string): boolean => a !== "" && b !== "" && a.toLowerCase() === b.toLowerCase();

const byActivity = (a: WorkThread, b: WorkThread): number => b.activity - a.activity || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/** RoutePRWork with PRWorkPublic: the rule, as pr.get's work. */
export function routeWork(input: { head: string; asker: string; self: string; threads: readonly WorkThread[]; clones: string }): Work {
  const { head, asker, self, clones } = input;
  const fresh: WorkPlace = {};
  const place = (t: WorkThread, opens = false): WorkPlace => ({ threadId: t.id, ...(t.id === asker ? { asks: true } : {}), ...(opens ? { opens: true } : {}) });
  const mine = input.threads.filter((t) => t.user && t.id !== "" && t.id !== self).sort(byActivity);
  let goes: WorkPlace = fresh;
  const others: WorkPlace[] = [];
  for (const t of mine) {
    if (asker !== "" && t.id === asker) goes = place(t);
    else if (!t.archived) others.push(place(t));
  }
  const fix: WorkRoute = { goes, places: [...(goes === fresh ? [] : [goes]), ...others, fresh] };
  const linking = mine.filter((t) => !t.archived);
  const reviews = linking.filter((t) => t.review).sort((a, b) => b.reviewedAt - a.reviewedAt || byActivity(a, b));
  const onHead = reviews.find((t) => head === "" || sameSha(t.reviewHead, head));
  let review: WorkRoute;
  let reviewed: Work["reviewed"];
  const [latest] = reviews;
  if (onHead) {
    const open = place(onHead, true);
    review = { goes: open, places: [open, fresh] };
    reviewed = { threadId: onHead.id, ...(onHead.reviewHead ? { head: onHead.reviewHead } : {}), current: true };
  } else if (latest) {
    const places = reviews.map((t) => place(t));
    review = { goes: places[0] ?? fresh, places: [...places, fresh] };
    reviewed = { threadId: latest.id, ...(latest.reviewHead ? { head: latest.reviewHead } : {}), current: false };
  } else {
    review = { goes: fresh, places: [fresh, ...linking.map((t) => place(t))] };
  }
  return { fix, review, ...(reviewed ? { reviewed } : {}), ...(clones ? { clones } : {}) };
}

/** PRWorkClones: GitHub's name for the repository (else slug) when no project is a clone of either; "" when one is. */
export function workClones(projectSlugs: readonly string[], slug: string, canon: string): string {
  const is = (s: string) => s !== "" && projectSlugs.some((p) => p !== "" && p.toLowerCase() === s.toLowerCase());
  return is(slug) || is(canon) ? "" : canon || slug;
}

/** Where a task of kind goes (PRWork.Route): review's route for a review, fix's for the others. */
export const routeOf = (w: Work, review: boolean): WorkRoute => (review ? w.review : w.fix);
