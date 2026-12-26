import { vi } from "vitest";
import type { PageWatch, PageWatchUpdate, PageWatchValue } from "@/api/pageWatches";

/** One stream of a page's watches, as the daemon has it. */
export interface WatchStream {
  page: object;
  signal: AbortSignal;
  watches: Map<number, PageWatch>;
  /** How many messages it has said. */
  number: number;
  /** One message, with the watches whose value of it is still to come. Nothing takes it once the stream has ended. */
  say: (values: PageWatchValue[], later?: number[]) => void;
  end: (err: unknown) => void;
}

/** The daemon of `@/api/pageWatches`: `answer` is the first value of each watch that starts, if it has one. */
export const watchDaemon = {
  streams: [] as WatchStream[],
  /** What each change started and ended. */
  changes: [] as { start: number[]; end: number[] }[],
  /** What each stream started with, in the order they opened. */
  opened: [] as number[][],
  answer: undefined as ((watch: PageWatch) => Omit<PageWatchValue, "id"> | undefined) | undefined,
  /** The message that has what an action did, of the stream that the page has then. Without it, the last one that was said. */
  settle: undefined as ((stream: WatchStream) => number | Promise<number>) | undefined,
  /** Every watch that was started, also those that have ended. */
  started: () => started,
  reset() {
    this.streams = [];
    this.changes = [];
    this.opened = [];
    this.answer = undefined;
    this.settle = undefined;
    started = [];
    sessions.clear();
  },
};
let started: PageWatch[] = [];
const sessions = new Map<string, WatchStream>();

/** Starts watches on a stream, and says the first values of those that have one. */
function begin(stream: WatchStream, watches: PageWatch[]) {
  const values: PageWatchValue[] = [];
  for (const watch of watches) {
    started.push(watch);
    stream.watches.set(watch.id, watch);
    const value = watchDaemon.answer?.(watch);
    if (value) values.push({ id: watch.id, ...value });
  }
  if (values.length) stream.say(values);
}

async function* open(page: object, session: string, start: PageWatch[], signal: AbortSignal): AsyncGenerator<PageWatchUpdate> {
  const queue: (() => PageWatchUpdate)[] = [];
  let wake: () => void = () => {};
  const put = (next: () => PageWatchUpdate) => { queue.push(next); wake(); };
  const stream: WatchStream = {
    page, signal, watches: new Map(), number: 0,
    say: (values, later = []) => {
      const number = ++stream.number;
      put(() => ({ values, later }));
      put(() => ({ number }));
    },
    end: err => { put(() => { throw err as Error; }); },
  };
  signal.addEventListener("abort", () => { wake(); });
  watchDaemon.streams.push(stream);
  watchDaemon.opened.push(start.map(w => w.id));
  sessions.set(session, stream);
  // Said after the first message, which the queue comes after.
  begin(stream, start);
  try {
    yield { values: [], later: [] };
    while (!signal.aborted) {
      const next = queue.shift();
      if (next) yield next();
      else await new Promise<void>(resolve => { wake = resolve; });
    }
  } finally {
    sessions.delete(session);
  }
}

/** For vi.mock("@/api/pageWatches"). */
export const watchFakes = {
  watchFrontendResources: vi.fn(open),
  watchArtifactResources: vi.fn(open),
  changePageWatches: vi.fn((session: string, start: PageWatch[], end: number[]): Promise<void> => {
    const stream = sessions.get(session);
    if (!stream) return Promise.reject(new Error("the page's watches are over"));
    watchDaemon.changes.push({ start: start.map(w => w.id), end });
    for (const id of end) stream.watches.delete(id);
    begin(stream, start);
    return Promise.resolve();
  }),
  settlePageWatches: vi.fn<(session: string, signal?: AbortSignal, began?: number, action?: string) => Promise<number>>(async session => {
    const stream = sessions.get(session);
    if (!stream) throw new Error("the page's watches are over");
    return await (watchDaemon.settle?.(stream) ?? stream.number);
  }),
};
