/**
 * A thread waiting on its child threads: it ended its turn while threads it subscribed to still
 * work, so the daemon will wake it and it needs nothing from the user. The daemon says so with
 * status "idle" and the reason "waiting on 2 child threads" (with " and 1 subagent", " and 1
 * shell" when its own background work keeps it too; "waiting" alone while only a wake to it is
 * queued). It sorts under the sidebar's Working footer (lib/thread threadGroup), never counts in
 * the window title or the dock, and its row says "Waiting". Pure.
 */
import type { ThreadView } from "@/api/threads";
import { isWaiting, threadBadge } from "./thread";

/** The thread list as read here (stores/threads ThreadsData). */
interface ThreadsData {
  byId: Readonly<Record<string, ThreadView>>;
  order: readonly string[];
}

/**
 * What the daemon says the thread waits on, from its reason "waiting on " + the non-zero
 * parts joined by " and ", in this order: "the user" (a worker whose request to the user its
 * lead shows), "N child thread(s)", "N thread(s)" (threads it did not create: one it asked
 * something), "N subagent(s)", "N shell(s)" (with the commands the user allowed it) ("waiting
 * on 2 child threads and 1 subagent"). "waiting" alone (a queued wake) and any other reason
 * read all zero; an unknown part is skipped.
 */
export interface WaitingParts {
  user: boolean;
  children: number;
  threads: number;
  subagents: number;
  shells: number;
}

const PART = /^(\d+) (child threads?|threads?|subagents?|shells?)$/;

/** The reason's parts (WaitingParts); all zero for "waiting" alone or any other reason. */
export function waitingParts(reason: string): WaitingParts {
  const out: WaitingParts = { user: false, children: 0, threads: 0, subagents: 0, shells: 0 };
  if (!reason.startsWith("waiting on ")) return out;
  for (const part of reason.slice("waiting on ".length).split(" and ")) {
    if (part.trim() === "the user") {
      out.user = true;
      continue;
    }
    const m = PART.exec(part.trim());
    if (!m) continue;
    const n = Number.parseInt(m[1] ?? "", 10);
    const what = m[2] ?? "";
    if (what.startsWith("child")) out.children = n;
    else if (what.startsWith("thread")) out.threads = n;
    else if (what.startsWith("subagent")) out.subagents = n;
    else out.shells = n;
  }
  return out;
}

/** How many other threads, children or not, the daemon says it waits on: 3 for "waiting on 2 child threads and 1 thread (and …)"; 0 when it names none. */
export function waitingCount(s: Pick<ThreadView, "status" | "statusReason">): number {
  if (!isWaiting(s)) return 0;
  const p = waitingParts(s.statusReason);
  return p.children + p.threads;
}

const count = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

/** Whether the thread waits on the user: a request of its own to them, which a thread above it shows. */
export function waitsOnUser(s: Pick<ThreadView, "status" | "statusReason">): boolean {
  return isWaiting(s) && waitingParts(s.statusReason).user;
}

/**
 * The tooltip's sentence: "Waiting on 2 child threads and 1 subagent", "Waiting on 1
 * shell", "Waiting on you"; "Waiting on a wake" when no part is set (the bare "waiting").
 */
export function waitingText(p: WaitingParts): string {
  const parts = [
    p.user ? "you" : "",
    p.children > 0 ? count(p.children, "child thread", "child threads") : "",
    p.threads > 0 ? count(p.threads, "thread", "threads") : "",
    p.subagents > 0 ? count(p.subagents, "subagent", "subagents") : "",
    p.shells > 0 ? count(p.shells, "shell", "shells") : "",
  ].filter(Boolean);
  return parts.length === 0 ? "Waiting on a wake" : `Waiting on ${parts.join(" and ")}`;
}

/** The tooltip lists this many names, then "+N more". */
export const WAITING_NAMES_CAP = 5;

/**
 * The names of the thread's children that keep it waiting, in spawn order: those working
 * (threadBadge busy) or themselves waiting, not archived. The daemon counts the targets of
 * its subscriptions, which the GUI does not see; an agent subscribes to the threads it
 * creates (`--notify`), so its busy children are the ones it waits on. The first `cap`
 * names, and how many more there are.
 */
export function waitingOnNames(data: ThreadsData, id: string, cap = WAITING_NAMES_CAP): { names: string[]; more: number } {
  const busy = data.order.filter((x) => {
    const t = data.byId[x];
    return x !== id && t?.createdBy === id && t.archivedAtMs === null && (threadBadge(t) === "busy" || isWaiting(t));
  });
  const names = busy.slice(0, cap).map((x) => data.byId[x]?.name || x);
  return { names, more: Math.max(0, busy.length - cap) };
}
