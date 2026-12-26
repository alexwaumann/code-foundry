import { timestampMs } from "@bufbuild/protobuf/wkt";
/** Everything that one page watches, on one stream (internal/store/plugin page_watches.go). */
import { Code, ConnectError } from "@connectrpc/connect";
import type { ChangeDataRequest, PageWatch, SettleDataRequest } from "../src/gen/codefoundry/v1/data_pb";
import { pageOperations } from "../src/api/pageOperations";
import { pageReadFailed } from "./pageReadFailed";
import { pageParts } from "./pageReads";
import { pageFailureOf, selectedOf, watchWhole, type Marks, type PageCaller, type Whole } from "./pageResources";
import { declaredArgs, declaredSelection } from "./pageResults";
import type { World } from "./world";

/** resources.go maxWatches. */
const maxWatches = 1000;
/** page_group.go pageWait. */
const pageWait = 250;
/** page_settle.go settleWait. */
const settleWait = 1000;

interface Value { id: bigint; dataJson?: string; error?: string; code?: string; cleared?: boolean; refused?: boolean }
interface Watch { id: bigint; feed: Feed; selected: (value: unknown) => unknown; said?: string }
/** One resource with its arguments, read once for all of the page's watches of it. */
interface Feed extends Marks { key: string; resource: string; area: string; stop: AbortController; watches: Set<Watch>; latest?: Whole; shown?: boolean; group?: Group | undefined; /** The changes that the page has of it. */ given: number }
/** Feeds that changed together. The page hears of none before all that it shows were read again, or pageWait has passed (page_group.go). */
interface Group { feeds: Set<Feed>; timer: ReturnType<typeof setTimeout> }

const sessions = new WeakMap<World, Map<string, Session>>();
/** The page that each session is of, as an act's reply names it (internal/api page_settled.go). */
const whose = new WeakMap<Session, string>();
const sessionsOf = (world: World) => {
  const of = sessions.get(world) ?? new Map<string, Session>();
  sessions.set(world, of);
  return of;
};

class Session {
  private readonly watches = new Map<bigint, Watch>();
  private readonly feeds = new Map<string, Feed>();
  private readonly told = new Map<bigint, Value>();
  /** Watches whose value for a change of which the next message has the rest is still to come (pageFeed.later). */
  private readonly later = new Set<bigint>();
  /** How many messages the page has, and whether another one was promised (Taken). */
  private taken = 0;
  private owed = false;
  private readonly settling = new Set<() => void>();
  /** The group of what changes in the task that runs now: the mock has one task for all that the daemon does as one change or one action. */
  private gathering: Group | undefined;
  private wake: (() => void) | undefined;
  private over: { err?: unknown } | undefined;

  constructor(private readonly world: World, private readonly caller: (resource: string) => PageCaller) {}

  change({ start, end }: Pick<ChangeDataRequest, "start" | "end">) {
    for (const id of end) this.end(id);
    for (const watch of start) this.start(watch);
  }

  /** The number of the message that has all that has changed by now (DataService.Settle), of the reads in `of` if given. */
  async settled(began?: number, of?: readonly string[]) {
    // A change is heard of in the task that it is made in (outdate), so in the next one all are.
    await new Promise(resolve => { setImmediate(resolve); });
    // One whose last change came before the action began is none of the action's.
    // Nor is one of a read that the action does not declare it changes.
    const need = [...this.feeds.values()].filter(feed => (began === undefined || (feed.changedAt ?? 0) >= began) && (!of || of.includes(feed.resource))).map(feed => ({ feed, number: feed.changed }));
    return await new Promise<bigint>(resolve => {
      const done = () => {
        clearTimeout(late);
        this.settling.delete(check);
        this.owed ||= this.told.size > 0;
        resolve(BigInt(this.taken + (this.owed ? 1 : 0)));
      };
      const check = () => {
        if (need.every(({ feed, number }) => feed.given >= number || feed.stop.signal.aborted)) done();
      };
      const late = setTimeout(done, settleWait);
      this.settling.add(check);
      check();
    });
  }

  private start({ id, resource, argsJson, select }: PageWatch) {
    if (this.watches.has(id)) return;
    try {
      const caller = this.caller(resource);
      const selected = declaredSelection(resource, select);
      // Who selects another part of a parted read reads another value (provider.go Parted).
      const part = pageParts.get(resource)?.(select) ?? "";
      const key = JSON.stringify([resource, declaredArgs(resource, argsJson, caller.thread), part]);
      if (this.watches.size >= maxWatches) throw pageReadFailed(`this page already has ${String(maxWatches)} watches, the most it may have; end some, or watch only what is in view`, "too-many");
      const there = this.feeds.get(key);
      const feed: Feed = there ?? { key, resource, area: resource.slice(0, resource.indexOf(".")), stop: new AbortController(), watches: new Set(), changed: 0, has: 0, given: 0 };
      const watch: Watch = { id, feed, selected };
      this.watches.set(id, watch);
      feed.watches.add(watch);
      if (feed.latest && !feed.group) this.tell(watch, feed.latest);
      if (there) return;
      // Its first value has what others may not show yet.
      const behind = [...this.feeds.values()].find(({ area, group }) => group && area === feed.area);
      if (behind?.group) this.join(behind.group, feed);
      this.feeds.set(key, feed);
      feed.outdated = () => { this.outdate(feed); };
      void this.follow(feed, caller, { resource, argsJson, ...(part && { select }) });
    } catch (err) {
      this.refuse(id, err);
    }
  }

  private async follow(feed: Feed, caller: PageCaller, query: { resource: string; argsJson: string; select?: string[] }) {
    try {
      // All that one value changes is told here at once, so it goes out in one message.
      for await (const read of watchWhole(this.world, caller, query, feed.stop.signal, feed)) {
        feed.latest = read;
        if (feed.group) this.check(feed.group);
        else this.tellAll(feed);
      }
      // As the daemon's own streams, when it goes away.
      if (!feed.stop.signal.aborted) this.finish();
    } catch (err) {
      if (feed.stop.signal.aborted) return;
      for (const watch of [...feed.watches]) {
        this.end(watch.id);
        this.refuse(watch.id, err);
      }
    }
  }

  /** Another change of the task that runs now concerns the feed. */
  private outdate(feed: Feed) {
    if (!this.gathering) setImmediate(() => {
      const group = this.gathering;
      this.gathering = undefined;
      if (group) this.check(group);
    });
    // The older of two groups goes on, so that nothing waits longer than pageWait.
    const now = this.gathering, group = feed.group ?? now ?? this.newGroup();
    this.gathering = group;
    this.join(group, feed);
    if (!now || now === group) return;
    for (const other of now.feeds) this.join(group, other);
    clearTimeout(now.timer);
  }

  private newGroup(): Group {
    const group: Group = { feeds: new Set(), timer: setTimeout(() => { this.release(group); }, pageWait) };
    return group;
  }

  private join(group: Group, feed: Feed) {
    feed.group = group;
    group.feeds.add(feed);
  }

  private check(group: Group) {
    if (group === this.gathering || [...group.feeds].some(feed => feed.shown && feed.has < feed.changed)) return;
    this.release(group);
  }

  private release(group: Group) {
    clearTimeout(group.timer);
    if (this.gathering === group) this.gathering = undefined;
    for (const feed of group.feeds) {
      feed.group = undefined;
      const behind = feed.shown && feed.has < feed.changed;
      this.tellAll(feed);
      if (!behind) continue;
      for (const watch of feed.watches) this.later.add(watch.id);
      this.wake?.();
    }
    group.feeds.clear();
  }

  private tellAll(feed: Feed) {
    if (!feed.latest) return;
    feed.shown = true;
    for (const watch of feed.watches) this.tell(watch, feed.latest);
    feed.given = feed.has;
    for (const check of [...this.settling]) check();
  }

  private tell(watch: Watch, whole: Whole) {
    const value = selectedOf(whole, watch.selected);
    const said = JSON.stringify(value);
    if (said === watch.said) return;
    watch.said = said;
    this.told.set(watch.id, { id: watch.id, ...value });
    this.later.delete(watch.id);
    this.wake?.();
  }

  /** An error that is none for a page, as when it lost its trust, is the end of them all. */
  private refuse(id: bigint, err: unknown) {
    const failure = pageFailureOf(err);
    if (!failure) {
      this.finish(err);
      return;
    }
    this.told.set(id, { id, error: failure.error, code: failure.code, refused: true });
    this.wake?.();
  }

  private end(id: bigint) {
    const watch = this.watches.get(id);
    this.told.delete(id);
    this.later.delete(id);
    if (!watch) return;
    this.watches.delete(id);
    watch.feed.watches.delete(watch);
    if (watch.feed.watches.size) return;
    const { feed } = watch, { group } = feed;
    this.feeds.delete(feed.key);
    feed.stop.abort();
    for (const check of [...this.settling]) check();
    if (!group) return;
    feed.group = undefined;
    group.feeds.delete(feed);
    this.check(group);
  }

  finish(err?: unknown) {
    this.over ??= { err };
    for (const id of [...this.watches.keys()]) this.end(id);
    this.wake?.();
  }

  async *values() {
    yield { values: [], later: [] };
    for (;;) {
      if (!this.told.size && !this.later.size && !this.owed && !this.over) await new Promise<void>(resolve => { this.wake = resolve; });
      if (this.over) {
        if (this.over.err) throw this.over.err as Error;
        return;
      }
      const values = [...this.told.values()].sort((a, b) => Number(a.id - b.id));
      const later = [...this.later].sort((a, b) => Number(a - b));
      this.told.clear();
      this.later.clear();
      if (!values.length && !later.length && !this.owed) continue;
      this.owed = false;
      yield { values, later, number: BigInt(++this.taken) };
    }
  }
}

/** `caller` says who asks for a resource, or throws when the page may not have it. `who` is the page, as its act names it. */
export async function* watchPage(world: World, name: string, start: PageWatch[], caller: (resource: string) => PageCaller, who: string, signal: AbortSignal) {
  const open = sessionsOf(world);
  if (!name || open.has(name)) throw new ConnectError("a page's watches need a name of their own", Code.InvalidArgument);
  const session = new Session(world, caller);
  whose.set(session, who);
  // As a change at once: their values follow the empty first message.
  session.change({ start, end: [] });
  const end = () => { session.finish(); };
  open.set(name, session);
  signal.addEventListener("abort", end, { once: true });
  try {
    yield* session.values();
  } finally {
    signal.removeEventListener("abort", end);
    open.delete(name);
    end();
  }
}

/**
 * The number for the reply of an act of the page `who` that ran from `began` (InvokeCommandResponse.settled):
 * what Settle answers for it, by the watches of `name`. Undefined for no session, or one of another page.
 */
export async function actSettled(world: World, name: string, who: string, began: number, action: string): Promise<bigint | undefined> {
  const session = name ? sessionsOf(world).get(name) : undefined;
  if (!session || whose.get(session) !== who) return undefined;
  const op = pageOperations.get(action);
  return session.settled(began, op?.kind === "read" ? undefined : op?.changes);
}

/** DataService.Change */
export function changePageWatches(world: World, q: ChangeDataRequest) {
  const session = sessionsOf(world).get(q.session);
  if (!session) throw new ConnectError("the page's watches are over", Code.NotFound);
  session.change(q);
  return {};
}

/** DataService.Settle */
export async function settlePageWatches(world: World, q: SettleDataRequest) {
  const session = sessionsOf(world).get(q.session);
  if (!session) throw new ConnectError("the page's watches are over", Code.NotFound);
  // An action that the page may ask for says what it changes; without one, anything may have.
  const op = q.action ? pageOperations.get(q.action) : undefined;
  return { number: await session.settled(q.began && timestampMs(q.began), op?.kind === "read" ? undefined : op?.changes) };
}
