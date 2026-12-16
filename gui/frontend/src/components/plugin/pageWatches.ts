import { changePageWatches, type PageWatch, type PageWatchUpdate, type PageWatchValue } from "@/api/pageWatches";
import { pageFailure, type PageFailure } from "@/api/pageFailure";
import { backoffDelay, isPermanent, runStream } from "@/api/stream";
import { frameNonce } from "@/lib/bridge";
import type { PageStreams } from "./pageStreams";

/** How many watches one page may have: maxWatches of the page (pageClient.js) and of the daemon (internal/store/plugin resources.go). */
const maxWatches = 1000;
/** How long a value of a new stream waits for the others at most, as a change does in the daemon (pageWait in internal/store/plugin page_group.go). */
const restartWait = 250;
const tooMany = { ok: false, code: "too-many", error: `This page already has ${String(maxWatches)} watches, the most it may have. End some, or watch only what is in view.` } as const;

type Result = PageWatchValue["result"] | { ok: false; revoked: true; error: string };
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
  open: (session: string, signal: AbortSignal) => AsyncIterable<PageWatchUpdate>;
  /** All that one message of the daemon says goes to the page in one, so that it shows it in one frame. */
  tell: (values: WatchTold[]) => void;
  /** What to tell the page when an error means that it may watch nothing any more. */
  lost?: (err: unknown) => Result | null;
}

/** The stream goes on without what the page asked for since, so it has to be opened again. The page hears nothing of it: only the next attempt can say whether something is wrong. */
class ChangeFailed extends Error {}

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
  /** The open stream, once the daemon takes changes of it. */
  private live: { session: string; signal: AbortSignal; fail: () => void } | undefined;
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
  private restart: { missing: Set<number>; held: Map<number, WatchTold>; timer: ReturnType<typeof setTimeout> } | undefined;

  constructor(private readonly feeds: PageStreams, private readonly source: Source) {}

  has(id: number) { return this.watches.has(id); }

  add(watch: PageWatch) {
    if (this.watches.size >= maxWatches) {
      this.source.tell([{ id: watch.id, result: tooMany, ended: true }]);
      return;
    }
    this.watches.set(watch.id, watch);
    this.start.add(watch.id);
    if (this.close) this.change();
    else this.close = this.feeds.subscribe(() => {
      const stop = runStream<PageWatchValue[]>({
        open: signal => this.attempt(signal),
        onEvent: values => { this.hear(values); },
        onError: err => { this.fail(err); },
      });
      return () => { this.live = undefined; stop(); };
    });
  }

  remove(id: number) {
    if (!this.watches.delete(id)) return;
    this.settle(id);
    this.shown.delete(id);
    this.restart?.held.delete(id);
    this.arrived(id);
    if (!this.start.delete(id)) this.end.add(id);
    if (this.watches.size) this.change();
    else this.clear();
  }

  clear() {
    this.close?.();
    this.close = undefined;
    this.watches.clear();
    this.start.clear();
    this.end.clear();
    this.shown.clear();
    this.dropRestart();
    for (const id of [...this.retries.keys()]) this.settle(id);
  }

  private async *attempt(outer: AbortSignal): AsyncGenerator<PageWatchUpdate> {
    const session = frameNonce();
    const own = new AbortController();
    const signal = AbortSignal.any([outer, own.signal]);
    const live = { session, signal, fail: () => { own.abort(new ChangeFailed()); } };
    try {
      for await (const update of this.source.open(session, signal)) {
        if (Array.isArray(update) && !update.length) {
          this.live = live;
          this.end.clear();
          for (const id of this.watches.keys()) this.start.add(id);
          this.restarted();
          this.change();
        }
        yield update;
      }
    } catch (err) {
      throw own.signal.aborted ? own.signal.reason : err;
    } finally {
      if (this.live === live) this.live = undefined;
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
    });
  }

  private hear(values: PageWatchValue[]) {
    const told: WatchTold[] = [];
    for (const { id, result, refused, cleared } of values) {
      if (!this.watches.has(id)) continue;
      const again = refused && !result.ok && result.code === "unavailable";
      if (again) this.retry(id);
      else this.settle(id);
      if (refused && !again) this.watches.delete(id);
      told.push({ id, result, ...(refused && !again && { ended: true }), ...(cleared && { cleared }) });
    }
    if (!told.length) return;
    for (const { id, ended } of told) {
      if (ended) this.shown.delete(id);
      else this.shown.add(id);
    }
    if (!this.restart) {
      this.source.tell(told);
      return;
    }
    for (const one of told) this.restart.held.set(one.id, one);
    for (const { id } of told) this.arrived(id);
  }

  private restarted() {
    this.dropRestart();
    if (!this.shown.size) return;
    this.restart = { missing: new Set(this.shown), held: new Map(), timer: setTimeout(() => { this.release(); }, restartWait) };
  }

  /** Nothing has to wait for this watch any more. */
  private arrived(id: number) {
    if (this.restart?.missing.delete(id) && !this.restart.missing.size) this.release();
  }

  private release() {
    const held = this.dropRestart();
    if (held.length) this.source.tell(held);
  }

  private dropRestart() {
    const held = [...this.restart?.held.values() ?? []];
    clearTimeout(this.restart?.timer);
    this.restart = undefined;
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
    const lost = this.source.lost?.(err);
    const result = lost ?? { ok: false as const, ...(pageFailure(err) satisfies PageFailure) };
    const ended = !!lost || isPermanent(err);
    // The next stream brings again what this one had not finished, but for a watch that is over.
    const over = this.dropRestart().filter(one => one.ended);
    const told: WatchTold[] = [...over, ...[...this.watches.keys()].map(id => ({ id, result, ...(ended && { ended: true as const }) }))];
    if (ended) this.clear();
    this.source.tell(told);
  }
}
