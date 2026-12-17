/** What useThreads shows: the active and the archived threads, which are two watches, as one list. */
import { client } from "./client";
import type { ThreadListResult, ThreadSummary } from "./operations";
import type { Threads } from "./view";

const active = { limit: 1000 }, archived = { onlyArchived: true, limit: 1000 };

/**
 * How long a thread that left one list stays while the other list says nothing new: as long as the
 * window waits for a page's watches after an action (settleWait in internal/store/plugin). The
 * two lists change in one message, unless one of them was slow to read or failed; a thread that
 * was deleted is in neither, and goes after this.
 */
const threadMoveWait = 1000;

type List = ThreadListResult | undefined;
/** A thread that has left one list, while the other has not changed since. */
interface Moving { row: ThreadSummary; archived: boolean; other: ThreadListResult; until: number }

/**
 * Both lists as one, whichever of them hears of a thread's move first. A thread in both is the one
 * of the list that changed last, and counts once; one that has left a list is kept until the other
 * list changes, for threadMoveWait at most. So a thread that is archived or brought back is one
 * row all along, and `total` counts the rows that `items` has.
 */
export function threadsStore() {
  const open = client.watched(client.watchKey("thread.list", active));
  const closed = client.watched(client.watchKey("thread.list", archived));
  const listeners = new Set<() => void>();
  const moving = new Map<string, Moving>();
  let had: { open: List; closed: List } = { open: undefined, closed: undefined };
  // Which list changed last: the turns at which each did.
  let turn = 0, openAt = 0, closedAt = 0;
  let value: Threads | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function update() {
    const o = open.get().data as List, c = closed.get().data as List;
    if (o === had.open && c === had.closed) return;
    const was = had;
    had = { open: o, closed: c };
    if (!o || !c) {
      moving.clear();
      value = null;
      return;
    }
    if (was.open && was.closed) {
      const openChanged = o !== was.open, closedChanged = c !== was.closed;
      turn++;
      if (openChanged) openAt = turn;
      if (closedChanged) closedAt = turn;
      const there = new Set([...o.items, ...c.items].map(thread => thread.id));
      for (const [id, one] of moving) {
        if (there.has(id) || (one.archived ? o : c) !== one.other) moving.delete(id);
      }
      // Only one of them changed: what left it may be on its way to the other.
      if (openChanged !== closedChanged) {
        const [before, other] = openChanged ? [was.open, c] : [was.closed, o];
        const until = Date.now() + threadMoveWait;
        for (const row of before.items) {
          if (!there.has(row.id)) moving.set(row.id, { row, archived: closedChanged, other, until });
        }
      }
    }
    value = merged(o, c);
    plan();
  }

  function merged(o: ThreadListResult, c: ThreadListResult): Threads {
    const inOpen = new Set(o.items.map(thread => thread.id));
    const inClosed = new Set(c.items.map(thread => thread.id));
    const closedLater = closedAt >= openAt;
    let twice = 0;
    const items: ThreadSummary[] = [];
    for (const thread of o.items) {
      if (inClosed.has(thread.id)) twice++;
      if (!inClosed.has(thread.id) || !closedLater) items.push(thread);
    }
    for (const one of moving.values()) if (!one.archived) items.push(one.row);
    for (const thread of c.items) if (!inOpen.has(thread.id) || closedLater) items.push(thread);
    for (const one of moving.values()) if (one.archived) items.push(one.row);
    return { items, more: o.more || c.more, total: o.total + c.total - twice + moving.size };
  }

  /** Ends the wait for the thread that has waited longest, when it is over. */
  function plan() {
    clearTimeout(timer);
    timer = undefined;
    if (!moving.size || !listeners.size) return;
    const next = Math.min(...[...moving.values()].map(one => one.until));
    timer = setTimeout(() => {
      timer = undefined;
      const now = Date.now();
      for (const [id, one] of moving) if (one.until <= now) moving.delete(id);
      if (had.open && had.closed) value = merged(had.open, had.closed);
      plan();
      for (const listener of [...listeners]) listener();
    }, Math.max(0, next - Date.now()));
  }

  return {
    get: (): Threads | null => {
      update();
      return value;
    },
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      const hear = () => {
        update();
        notify();
      };
      const stops = [open.subscribe(hear), closed.subscribe(hear)];
      return () => {
        for (const stop of stops) stop();
        listeners.delete(notify);
        if (listeners.size) return;
        // Nobody shows them: the next one begins with what the lists say then.
        moving.clear();
        had = { open: undefined, closed: undefined };
        plan();
      };
    },
  };
}
