import { changePageWatches, settlePageWatches, type PageWatch, type PageWatchMessage, type PageWatchUpdate, type PageWatchValue } from "@/api/pageWatches";
import type { SettledReply } from "@/api/pageAct";
import { failed, pageFailure } from "@/api/pageFailure";
import { isTransportError } from "@/api/endpoint";
import { backoffDelay, HEARTBEAT, isPermanent, runStream, type Heartbeat } from "@/api/stream";
import { frameNonce } from "@/lib/bridge";
import type { PageStreams } from "./pageStreams";

/** How many watches one page may have: maxWatches of the page (pageClient.js) and of the daemon (internal/store/plugin resources.go). */
export const maxWatches = 1000;
/** How long a value of a new stream waits for the others at most, as a change does in the daemon (pageWait in internal/store/plugin page_group.go). */
const restartWait = 250;
/**
 * How long the result of an action waits for the page's watches at most. The daemon waits for a
 * second (settleWait in internal/store/plugin page_settle.go). The rest is for a stream that was
 * lost meanwhile: the page has to hear of its action all the same.
 */
const settleLimit = 1500;
/**
 * What of settleLimit the daemon may already have spent when an action's reply brings the number
 * (InvokeCommandResponse.settled): it waited for the reads in the reply, for settleWait at most. The
 * page then waits the rest, so that from the action's end it waits settleLimit at most, as when it
 * asks Settle.
 */
const settleWait = 1000;
/**
 * How long a page is not told that its watches are cut off. A restart of the daemon takes about two
 * seconds, in which a page keeps what it shows, and would only print an error over it that nobody
 * can do anything about.
 */
export const quietWait = 5000;
const tooMany = failed("too-many", `this page already has ${String(maxWatches)} watches, the most it may have: end some, or watch only what is in view`);

type Result = PageWatchValue["result"];
/**
 * What the page hears of one of its watches. `ended`: nothing more comes, unless it asks again.
 *
 * A failure can have the last value with it, which the page then shows. Without one the page drops
 * what it has if the watch has ended, since nobody follows the value any more, or if it was
 * `cleared`. Otherwise it keeps that: whoever says so has no value of its own to go by, as this
 * window while the daemon is away, or a daemon that has only just started.
 */
export interface WatchTold { id: number; result: Result; ended?: true; cleared?: true }

interface Source {
  /** A stream that begins with the watches in `start`, which need no change. */
  open: (session: string, start: PageWatch[], signal: AbortSignal) => AsyncIterable<PageWatchUpdate>;
  /**
   * All that one message of the daemon says goes to the page in one, so that it shows it in one
   * frame. `later` are the watches whose value for what changed is still to come, as the page may
   * want to know of half of a change (PageWatchMessage).
   */
  tell: (values: WatchTold[], later: number[]) => void;
  /** What to tell the page when an error means that it may watch nothing any more. */
  lost?: (err: unknown) => Result | null;
  /**
   * Whether the page's run is away: its plugin's stream broke off under it, as when the daemon
   * restarts, and its next run is not live yet (SurfaceEntry.away).
   */
  away?: () => boolean;
}

/** The stream goes on without what the page asked for since, so it has to be opened again. The page hears nothing of it: only the next attempt can say whether something is wrong. */
class ChangeFailed extends Error {}

/** What a new stream holds of a watch once `next` comes after `was`: a failure with no value after a clear still has none. */
function heldAfter(was: WatchTold | undefined, next: WatchTold): WatchTold {
  return was?.cleared && !next.result.ok && next.result.data === undefined ? { ...next, cleared: true } : next;
}

/**
 * Everything that one page watches, on one stream, whichever kind of page it is. The stream is
 * there while the page watches anything. What is watched is told apart from it, in changes that
 * go one after another, so a list of rows that come into view together is one change.
 */
export class PageWatches {
  private readonly watches = new Map<number, PageWatch>();
  private readonly start = new Set<number>();
  private readonly end = new Set<number>();
  private close: (() => void) | undefined;
  /** The open stream, once the daemon takes changes of it. `number` is of the last message that the page has (PageWatchUpdate). */
  private live: { session: string; signal: AbortSignal; fail: () => void; number: number } | undefined;
  private changing = false;
  /** Watches that are refused for now, with how often they were. */
  private readonly retries = new Map<number, { attempt: number; timer: ReturnType<typeof setTimeout> }>();
  /** Watches that the page has heard something of. */
  private readonly shown = new Set<number>();
  /**
   * What a new stream has brought so far. Each watch starts anew there, and the first one to
   * answer may have changed with others since the last stream, of which the page still shows the
   * old value. So it gets all of them together.
   */
  private restart: { missing: Set<number>; held: Map<number, WatchTold>; later: Set<number>; timer: ReturnType<typeof setTimeout> } | undefined;
  /** Set from when a stream is lost until the page has a value again. `late`: it is told at once now, as it is cut off for longer than quietWait. */
  private outage: { late: boolean; told: WatchTold[]; timer: ReturnType<typeof setTimeout> } | undefined;
  /** Who waits for any of the above to be another (settled). */
  private readonly waiting = new Set<() => void>();
  /** Ends the stream's wait for its next try (retryNow). */
  private wakeStream: (() => void) | undefined;
  /** The page's run came back while a try was under way: the next one goes without a wait. */
  private soon = false;
  /** The page's run was away when the stream's current try began, so the daemon refuses it. */
  private triedAway = false;

  constructor(private readonly feeds: PageStreams, private readonly source: Source) {}

  has(id: number) { return this.watches.has(id); }

  /**
   * Starts the watches that a page asked for together. All of them are in before the stream opens
   * or the next change goes, so a page's first stream starts with every watch of its first render.
   */
  add(watches: PageWatch[]) {
    const room = Math.max(0, maxWatches - this.watches.size);
    const over = watches.slice(room);
    if (over.length) this.source.tell(over.map(({ id }) => ({ id, result: tooMany, ended: true })), []);
    if (!room || !watches.length) return;
    for (const watch of watches.slice(0, room)) {
      this.watches.set(watch.id, watch);
      this.start.add(watch.id);
    }
    if (this.close) this.change();
    else this.close = this.feeds.subscribe(() => {
      const stop = runStream<PageWatchMessage>({
        open: signal => this.attempt(signal),
        onEvent: ({ values, later }) => { this.hear(values, later); },
        onError: err => { this.fail(err); },
        sleep: (ms, signal) => this.nap(ms, signal),
      });
      return () => { this.live = undefined; stop(); };
    });
  }

  remove(id: number) {
    if (!this.watches.delete(id)) return;
    this.settle(id);
    this.shown.delete(id);
    this.restart?.held.delete(id);
    this.restart?.later.delete(id);
    this.arrived(id);
    if (!this.start.delete(id)) this.end.add(id);
    if (this.watches.size) this.change();
    else this.clear();
  }

  /**
   * The page's run is live again, as after a restart: a stream that the daemon refused until then
   * goes again now, rather than after its back-off.
   */
  retryNow() {
    if (!this.close) return;
    // What the outage would say once it took quietWait is not so now: the next stream has as long.
    if (this.outage && !this.outage.late) {
      clearTimeout(this.outage.timer);
      const { told } = this.outage;
      this.outage = undefined;
      this.quiet(told);
    }
    if (this.wakeStream) this.wakeStream();
    else this.soon = true;
  }

  /** The stream's wait before its next try, which retryNow cuts short. */
  private nap(ms: number, signal: AbortSignal) {
    if (this.soon) {
      this.soon = false;
      return Promise.resolve();
    }
    return new Promise<void>(resolve => {
      const done = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", done);
        if (this.wakeStream === done) this.wakeStream = undefined;
        resolve();
      };
      const timer = setTimeout(done, ms);
      signal.addEventListener("abort", done);
      this.wakeStream = done;
    });
  }

  /**
   * Resolves once the page was told all that had changed since `began` (Date.now() when its action
   * began) until the call, so that the result of its action can follow. A watch that the action did
   * not change is not waited for, nor, for a declared `action` (pageapi), one of a read that it does
   * not declare it changes. Whoever calls it posts that result next: both go through one port,
   * which keeps their order. It never fails, and takes settleLimit at most. `reply` is the number
   * that the action's reply brought for a stream (settleSession): while that stream is still the
   * one, it is waited for, and the daemon is not asked again.
   */
  async settled(began?: number, action?: string, reply?: SettledReply): Promise<void> {
    if (!this.watches.size) return;
    // The reply's number holds for its own stream only, and only one that takes no change now.
    const given = this.live && !this.changing && reply?.session === this.live.session ? reply.number : undefined;
    const late = new AbortController();
    const timer = setTimeout(() => {
      late.abort();
      this.wake();
    }, given === undefined ? settleLimit : settleLimit - settleWait);
    await Promise.race([this.upToDate(late.signal, began, action, given), new Promise(resolve => { late.signal.addEventListener("abort", resolve); })]);
    clearTimeout(timer);
  }

  /**
   * The stream whose number an action's reply may bring (InvokeCommandRequest.settle): the open
   * one, while the daemon takes its changes and none is under way, as for asking Settle. None
   * otherwise, and settled asks.
   */
  settleSession(): string | undefined {
    return this.watches.size && this.live && !this.changing ? this.live.session : undefined;
  }

  private async upToDate(late: AbortSignal, began: number | undefined, action: string | undefined, given: number | undefined) {
    const inTime = () => !late.aborted;
    while (this.watches.size && inTime()) {
      const { live } = this;
      // The next stream begins with what is true then, so only a page that shows something
      // already has to wait for it.
      if (!live && !this.shown.size) return;
      // The reply's number is for the stream that it was given for: once, and if that is still the one.
      const number = given ?? (live && !this.changing
        ? await settlePageWatches(live.session, live.signal, began, action).catch(() => undefined)
        : undefined);
      given = undefined;
      if (live && number !== undefined) {
        while (this.live === live && inTime() && (live.number < number || this.restart)) await this.another();
        if (this.live === live) return;
      } else if (this.live === live && inTime()) await this.another();
    }
  }

  private another() {
    return new Promise<void>(resolve => { this.waiting.add(resolve); });
  }

  private wake() {
    const waiting = [...this.waiting];
    this.waiting.clear();
    for (const go of waiting) go();
  }

  clear() {
    this.close?.();
    this.close = undefined;
    this.watches.clear();
    this.start.clear();
    this.end.clear();
    this.shown.clear();
    this.dropRestart();
    this.reached();
    this.soon = false;
    for (const id of [...this.retries.keys()]) this.settle(id);
    this.wake();
  }

  private async *attempt(outer: AbortSignal): AsyncGenerator<PageWatchMessage | Heartbeat> {
    const session = frameNonce();
    this.triedAway = this.source.away?.() ?? false;
    const own = new AbortController();
    const signal = AbortSignal.any([outer, own.signal]);
    const live = { session, signal, fail: () => { own.abort(new ChangeFailed()); }, number: 0 };
    // What the stream starts with: the first change is only what the page asked for or ended since.
    const opened = new Set(this.watches.keys());
    try {
      for await (const update of this.source.open(session, [...this.watches.values()], signal)) {
        if (update !== HEARTBEAT && "number" in update) {
          live.number = update.number;
          this.wake();
          continue;
        }
        if (update !== HEARTBEAT && !update.values.length && !update.later.length) {
          this.live = live;
          this.soon = false;
          this.start.clear();
          this.end.clear();
          for (const id of this.watches.keys()) if (!opened.has(id)) this.start.add(id);
          for (const id of opened) if (!this.watches.has(id)) this.end.add(id);
          this.restarted();
          this.change();
          this.wake();
        }
        yield update;
      }
    } catch (err) {
      throw own.signal.aborted ? own.signal.reason : err;
    } finally {
      if (this.live === live) this.live = undefined;
      this.wake();
    }
  }

  private change() {
    const { live } = this;
    if (!live || this.changing || !(this.start.size || this.end.size)) return;
    const start = [...this.start].flatMap(id => this.watches.get(id) ?? []);
    const end = [...this.end];
    this.start.clear();
    this.end.clear();
    this.changing = true;
    void changePageWatches(live.session, start, end, live.signal).catch(() => { live.fail(); }).finally(() => {
      this.changing = false;
      this.change();
      this.wake();
    });
  }

  private hear(values: PageWatchValue[], later: number[]) {
    const told: WatchTold[] = [];
    for (const { id, result, refused, cleared } of values) {
      if (!this.watches.has(id)) continue;
      const again = refused && !result.ok && (result.code === "unavailable" || result.code === "timeout");
      if (again) this.retry(id);
      else this.settle(id);
      if (refused && !again) this.watches.delete(id);
      told.push({ id, result, ...(refused && !again && { ended: true }), ...(cleared && { cleared }) });
    }
    const coming = later.filter(id => this.watches.has(id));
    if (!told.length && !coming.length) return;
    for (const { id, ended } of told) {
      if (ended) this.shown.delete(id);
      else this.shown.add(id);
    }
    if (!this.restart) {
      this.reached();
      this.source.tell(told, coming);
      return;
    }
    for (const one of told) {
      this.restart.held.set(one.id, heldAfter(this.restart.held.get(one.id), one));
      this.restart.later.delete(one.id);
    }
    for (const id of coming) this.restart.later.add(id);
    for (const { id } of told) this.arrived(id);
  }

  /**
   * A stream begins. What the one before had brought and not told yet is newer than what the page
   * shows, a value that it said is gone above all: the new buffer starts with it, so that it is told
   * with the rest of the new stream, or with its failure, however many streams begin before then.
   */
  private restarted() {
    const held = new Map(this.dropRestart().map(one => [one.id, one]));
    if (!this.shown.size) {
      if (held.size) this.source.tell([...held.values()], []);
      return;
    }
    this.restart = { missing: new Set(this.shown), held, later: new Set(), timer: setTimeout(() => { this.release(); }, restartWait) };
  }

  /** Nothing has to wait for this watch any more. */
  private arrived(id: number) {
    if (this.restart?.missing.delete(id) && !this.restart.missing.size) this.release();
  }

  /** Gives the page what the new stream has brought, and says which of the rest are still to come. */
  private release() {
    const later = [...new Set([...this.restart?.later ?? [], ...this.restart?.missing ?? []])];
    const held = this.dropRestart();
    if (held.length) this.reached();
    if (held.length || later.length) this.source.tell(held, later);
  }

  private dropRestart() {
    const held = [...this.restart?.held.values() ?? []];
    clearTimeout(this.restart?.timer);
    this.restart = undefined;
    this.wake(); // in a microtask, so after the values were told
    return held;
  }

  private retry(id: number) {
    const attempt = this.settle(id);
    this.retries.set(id, { attempt: attempt + 1, timer: setTimeout(() => {
      this.start.add(id);
      this.change();
    }, backoffDelay(attempt)) });
  }

  /** Ends the wait for another try, and says how many there were. */
  private settle(id: number) {
    const { attempt = 0, timer } = this.retries.get(id) ?? {};
    clearTimeout(timer);
    this.retries.delete(id);
    return attempt;
  }

  private fail(err: unknown) {
    if (err instanceof ChangeFailed) return;
    // The daemon refuses the stream until the page's next run is live, as for a few seconds after
    // it restarted. That is no news for the page, which keeps what it shows: the stream goes again
    // as soon as the run is live (retryNow). What the next stream brings, or its failure, is told.
    // The daemon is there, so an outage before it is over. A refusal that no try ends is told, as
    // the stream stops for good after it (runStream).
    if (!isTransportError(err) && !isPermanent(err) && (this.triedAway || this.source.away?.())) {
      this.reached();
      return;
    }
    const lost = this.source.lost?.(err);
    const result = lost ?? pageFailure(err);
    const ended = !!lost || isPermanent(err);
    // The next stream brings again what this one had not finished, but for a watch that is over,
    // and the page drops a value that it said is gone: one that has no value now has none to keep.
    const held = this.dropRestart();
    const over = held.filter(one => one.ended);
    const gone = new Set(held.flatMap(one => one.cleared && !one.ended ? [one.id] : []));
    const told: WatchTold[] = [...over, ...[...this.watches.keys()].map(id => ({
      id, result: { ...result }, ...(ended && { ended: true as const }), ...(gone.has(id) && { cleared: true as const }),
    }))];
    if (ended) this.clear();
    if (ended || this.outage?.late) {
      this.source.tell(told, []);
      return;
    }
    // Only this window knows of these, so they cannot wait.
    const now = told.filter(one => one.ended || one.cleared);
    if (now.length) this.source.tell(now, []);
    this.quiet(told.filter(one => !now.includes(one)));
  }

  /** The page is told of it if it goes on. A stream that is open by then brings what there is to say. */
  private quiet(told: WatchTold[]) {
    if (this.outage) {
      this.outage.told = told;
      return;
    }
    const outage = { late: false, told, timer: setTimeout(() => {
      outage.late = true;
      const still = outage.told.filter(({ id }) => this.watches.has(id));
      if (!this.live && still.length) this.source.tell(still, []);
    }, quietWait) };
    this.outage = outage;
  }

  private reached() {
    clearTimeout(this.outage?.timer);
    this.outage = undefined;
  }
}
