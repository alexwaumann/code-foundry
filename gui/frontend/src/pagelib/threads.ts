/** What useThreads shows: the active and the archived threads, which are two watches, as one list. */
import { client } from "./client";
import type { ThreadListResult, ThreadSummary } from "./operations";
import type { Threads } from "./view";

const limit = 1000;
const active = { limit }, archived = { onlyArchived: true, limit };

/**
 * How long a thread that left one list stays while the other list, which the host said is still to
 * come, says nothing new: as long as the window waits for a page's watches after an action
 * (settleWait in internal/store/plugin).
 */
const threadMoveWait = 1000;

type List = ThreadListResult | undefined;
/** A thread that has left one list, while the other has not changed since. */
interface Moving { row: ThreadSummary; archived: boolean; other: ThreadListResult; until: number }

/**
 * Both lists as one, whichever of them hears of a thread's move first. The two change in one
 * message, unless the read of one was slow: the host then says that its value is still to come
 * (`later`). A thread in both is the one of the list that changed last, and counts once. One that
 * has left a list while the other is still to come is kept until that one changes, for
 * threadMoveWait at most. So a thread that is archived or brought back is one row all along, and
 * `total` counts the rows that `items` has. One that has left a list while the other has nothing
 * to come is gone, as is one that fell off the end of a full list: neither is kept.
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
      // Only one of them changed, and the other is still to come: what left the one may be on
      // its way to the other.
      const since = openChanged === closedChanged ? undefined : (openChanged ? closed : open).later();
      if (since !== undefined && Date.now() - since < threadMoveWait) {
        const [before, now, other] = openChanged ? [was.open, o, c] : [was.closed, c, o];
        const until = since + threadMoveWait;
        const off = fellOff(before, now);
        for (const row of before.items) {
          if (!there.has(row.id) && !off.has(row.id)) moving.set(row.id, { row, archived: closedChanged, other, until });
        }
      }
    }
    value = merged(o, c);
    plan();
  }

  /**
   * The rows that a full list no longer has room for, as others came in above them: those after
   * the last that it still has. They are no move, as they may well be there still. A list that ends
   * with one that it did not have reaches further down than before, so nothing fell off it.
   */
  function fellOff(before: ThreadListResult, now: ThreadListResult) {
    const off = new Set<string>();
    const was = new Set(before.items.map(thread => thread.id));
    const last = now.items.at(-1);
    if (now.items.length < limit || !last || !was.has(last.id)) return off;
    const kept = new Set(now.items.map(thread => thread.id));
    for (const thread of [...before.items].reverse()) {
      if (kept.has(thread.id)) break;
      off.add(thread.id);
    }
    return off;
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
