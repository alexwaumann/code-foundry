import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageCallFailureSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { PageStreams } from "./pageStreams";
import { PageWatches, quietWait, type WatchTold } from "./pageWatches";

/** A refusal of the daemon that may pass, as it says one (internal/refuse): FailedPrecondition, unavailable in its detail. */
const passing = (text: string) => new ConnectError(text, Code.FailedPrecondition, undefined, [{ desc: PageCallFailureSchema, value: { code: "unavailable" } }]);

vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);

const told: WatchTold[][] = [];
/** The watches whose value was still to come, beside each message that said so. */
const later: number[][] = [];
let feeds: PageStreams;
let watches: PageWatches;
const ok = (data: unknown) => ({ refused: false, result: { ok: true, data } as const });
const failed = (code: "failed" | "unavailable") => ({ refused: true, result: { ok: false, error: code, code } as const });
const add = (...ids: number[]) => { watches.add(ids.map(id => ({ id, resource: "file.stat", argsJson: JSON.stringify({ id }) }))); };
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  watchDaemon.reset();
  told.length = 0;
  later.length = 0;
  feeds = new PageStreams();
  watches = new PageWatches(feeds, {
    open: (session, start, signal) => watchFakes.watchFrontendResources({}, session, start, signal),
    tell: (values, coming) => {
      told.push(values);
      if (coming.length) later.push(coming);
    },
    lost: err => ConnectError.from(err).code === Code.PermissionDenied ? { ok: false, code: "untrusted", error: "not trusted" } : null,
  });
});
afterEach(() => { watches.clear(); feeds.dispose(); vi.useRealTimers(); });

it("has one stream for all watches, and tells what came together together", async () => {
  watchDaemon.answer = ({ id }) => ok(id);
  add(1, 2, 3);
  await settled();
  // Asked for together, they start with the stream.
  expect(watchDaemon.opened).toEqual([[1, 2, 3]]);
  expect(watchDaemon.changes).toEqual([]);
  expect(told).toEqual([[1, 2, 3].map(id => ({ id, result: { ok: true, data: id } }))]);
  // While one change is on its way the next ones wait, and go as one.
  add(4);
  watches.remove(1);
  add(5);
  watches.remove(5);
  add(6);
  await settled();
  expect(watchDaemon.changes).toEqual([{ start: [4], end: [] }, { start: [6], end: [1] }]);
  expect(watchDaemon.streams).toHaveLength(1);
  // What was under way for one that has ended goes no further.
  told.length = 0;
  watches.remove(2);
  watchDaemon.streams[0]?.say([{ id: 2, ...ok("late") }, { id: 3, ...ok("new") }]);
  await settled();
  expect(told).toEqual([[{ id: 3, result: { ok: true, data: "new" } }]]);
  for (const id of [3, 4, 6]) watches.remove(id);
  expect(watchDaemon.streams[0]?.signal.aborted).toBe(true);
});

it("changes a stream that is opening by what the page asked for or ended meanwhile", async () => {
  watchDaemon.answer = ({ id }) => ok(id);
  const open = watchFakes.watchFrontendResources.getMockImplementation();
  let go = () => {};
  const opening = new Promise<void>(resolve => { go = resolve; });
  watchFakes.watchFrontendResources.mockImplementationOnce(async function* (page, session, start, signal) {
    await opening;
    if (open) yield* open(page, session, start, signal);
  });
  add(1, 2);
  await settled();
  add(3);
  watches.remove(1);
  go();
  await settled();
  expect(watchDaemon.opened).toEqual([[1, 2]]);
  expect(watchDaemon.changes).toEqual([{ start: [3], end: [1] }]);
  expect(told.flat().map(({ id }) => id)).toEqual([2, 3]);
});

it("starts every watch again on another stream", async () => {
  watchDaemon.answer = ({ id }) => ok(id);
  add(1, 2);
  await settled();
  watches.remove(1);
  told.length = 0;
  watchDaemon.streams[0]?.end(new ConnectError("gone", Code.Unavailable));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(watchDaemon.streams).toHaveLength(2);
  expect([...watchDaemon.streams[1]?.watches.keys() ?? []]).toEqual([2]);
  // The page never hears of the gap.
  expect(told).toEqual([[{ id: 2, result: { ok: true, data: 2 } }]]);
});

describe("cut off from the daemon", () => {
  const down = passing("page changed");
  const gone = (...ids: number[]) => ids.map(id => ({ id, result: { ok: false, error: "page changed", code: "unavailable" } }));
  /** No stream opens for this long, as while the daemon restarts. */
  const away = async (ms: number) => {
    const open = watchFakes.watchFrontendResources.getMockImplementation();
    // oxlint-disable-next-line require-yield -- it fails before it says anything
    watchFakes.watchFrontendResources.mockImplementation(async function* () { await Promise.resolve(); throw down; });
    watchDaemon.streams.at(-1)?.end(new TypeError("Load failed"));
    await vi.advanceTimersByTimeAsync(ms);
    if (open) watchFakes.watchFrontendResources.mockImplementation(open);
  };
  beforeEach(async () => {
    watchDaemon.answer = ({ id }) => ok(id);
    add(1, 2);
    await settled();
    told.length = 0;
  });

  it("says nothing for as long as a restart takes, also to a watch that starts then", async () => {
    await away(1000);
    add(3);
    await away(1000);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(told.flat().sort((a, b) => a.id - b.id)).toEqual([1, 2, 3].map(id => ({ id, result: { ok: true, data: id } })));
  });

  it("says so once it takes longer, with what was wrong last, and then each time", async () => {
    await away(quietWait - 1);
    watches.remove(2);
    expect(told).toEqual([]);
    await away(1);
    expect(told).toEqual([gone(1)]);
    await away(60_000);
    expect(told.length).toBeGreaterThan(1);
  });

  it("says so of a stream that opens and fails again and again", async () => {
    watchDaemon.answer = undefined;
    for (let i = 0; i < 20; i++) {
      watchDaemon.streams.at(-1)?.end(down);
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(told.flat().slice(0, 2)).toEqual(gone(1, 2));
  });

  it("begins to count anew once there was a value", async () => {
    await away(2000);
    await vi.advanceTimersByTimeAsync(60_000);
    told.length = 0;
    await away(quietWait - 1);
    expect(told).toEqual([]);
  });
});

describe("while the page's run is away", () => {
  /** What the daemon says of a page whose run is not live yet, as for a moment after it restarted. */
  const notYet = passing("the page changed before this action reached it; try again");
  let runAway = false;
  const open = watchFakes.watchFrontendResources.getMockImplementation();
  /** Every try of a stream fails with `err`, once `wait` is over if one is given. */
  const refuse = (err: unknown, wait?: Promise<void>) => {
    // oxlint-disable-next-line require-yield -- it fails before it says anything
    watchFakes.watchFrontendResources.mockImplementation(async function* () { await wait; throw err; });
  };
  /** The daemon takes the page's streams again. */
  const takes = () => { if (open) watchFakes.watchFrontendResources.mockImplementation(open); };
  afterEach(takes);
  beforeEach(async () => {
    watches.clear();
    runAway = false;
    watches = new PageWatches(feeds, {
      open: (session, start, signal) => watchFakes.watchFrontendResources({}, session, start, signal),
      tell: values => { told.push(values); },
      away: () => runAway,
    });
    watchDaemon.answer = ({ id }) => ok(id);
    add(1, 2);
    await settled();
    told.length = 0;
  });

  it("says nothing of the daemon's refusals, however long they go on, and opens again at once when the run is back", async () => {
    runAway = true;
    refuse(notYet);
    watchDaemon.streams[0]?.end(new TypeError("Load failed"));
    await vi.advanceTimersByTimeAsync(2000);
    // Long enough for the back-off to be seconds now: only the run coming back makes it go at once.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(told).toEqual([]);
    takes();
    const { length } = watchDaemon.opened;
    runAway = false;
    watches.retryNow();
    await settled();
    expect(watchDaemon.opened.slice(length)).toEqual([[1, 2]]);
    expect(told.flat()).toEqual([1, 2].map(id => ({ id, result: { ok: true, data: id } })));
  });

  it("says nothing of the refusal of a try that began while the run was away, and tries again at once", async () => {
    runAway = true;
    let go = () => {};
    refuse(notYet, new Promise<void>(resolve => { go = resolve; }));
    watchDaemon.streams[0]?.end(new TypeError("Load failed"));
    await vi.advanceTimersByTimeAsync(2000);
    // The run is back while that try is still on its way to the daemon, which refuses it.
    runAway = false;
    watches.retryNow();
    takes();
    go();
    await settled();
    expect(told.flat()).toEqual([1, 2].map(id => ({ id, result: { ok: true, data: id } })));
  });

  it("tells at once of a refusal that no try ends, as the watches are over then", async () => {
    runAway = true;
    const gone = new ConnectError("no such page", Code.NotFound);
    refuse(gone);
    watchDaemon.streams[0]?.end(gone);
    await settled();
    expect(told.flat().map(({ id, result, ended }) => ({ id, code: result.ok ? "ok" : result.code, ended }))).toEqual([{ id: 1, code: "not-found", ended: true }, { id: 2, code: "not-found", ended: true }]);
  });

  it("says that the daemon refuses once the run is not away", async () => {
    refuse(notYet);
    watchDaemon.streams[0]?.end(notYet);
    await vi.advanceTimersByTimeAsync(quietWait);
    expect(told.flat().map(({ id, result }) => ({ id, code: result.ok ? "ok" : result.code }))).toEqual([{ id: 1, code: "unavailable" }, { id: 2, code: "unavailable" }]);
  });
});

describe("on another stream", () => {
  const value = (id: number, data: unknown) => ({ id, result: { ok: true, data } });
  const say = (stream: number, ...values: (readonly [id: number, data: unknown])[]) => {
    watchDaemon.streams[stream]?.say(values.map(([id, data]) => ({ id, ...ok(data) })));
    return settled();
  };
  /** A page that shows 1 and 2, and has asked for 3, with the next stream open and nothing told of it. */
  const reopened = async () => {
    add(1, 2, 3);
    await settled();
    await say(0, [1, "old"]);
    await say(0, [2, "old"]);
    expect(told).toEqual([[value(1, "old")], [value(2, "old")]]);
    feeds.setHidden(true, 0);
    feeds.setHidden(false, 0);
    await settled();
    expect(watchDaemon.streams).toHaveLength(2);
    told.length = 0;
  };

  it("tells what the page shows already in one message", async () => {
    await reopened();
    await say(1, [1, "new"]);
    await say(1, [1, "newer"], [3, "first"]);
    expect(told).toEqual([]);
    await say(1, [2, "new"]);
    expect(told).toEqual([[value(1, "newer"), value(3, "first"), value(2, "new")]]);
    await say(1, [1, "later"]);
    expect(told.slice(1)).toEqual([[value(1, "later")]]);
  });

  it("waits for a watch no longer than for a change, and says that its value is still to come", async () => {
    await reopened();
    await say(1, [1, "new"]);
    await vi.advanceTimersByTimeAsync(249);
    expect(told).toEqual([]);
    await vi.advanceTimersByTimeAsync(1);
    expect(told).toEqual([[value(1, "new")]]);
    expect(later).toEqual([[2]]);
    await say(1, [2, "new"]);
    expect(told.slice(1)).toEqual([[value(2, "new")]]);
  });

  it("does not wait for one that the page ends", async () => {
    await reopened();
    await say(1, [1, "new"]);
    watches.remove(2);
    expect(told).toEqual([[value(1, "new")]]);
  });

  it("drops half of it when that stream ends too, but for what is over", async () => {
    await reopened();
    watchDaemon.streams[1]?.say([{ id: 1, ...ok("new") }, { id: 3, ...failed("failed") }]);
    watchDaemon.streams[1]?.end(new ConnectError("gone", Code.Unavailable));
    await settled();
    expect(told).toEqual([[{ id: 3, result: { ok: false, error: "failed", code: "failed" }, ended: true }]]);
    watchDaemon.answer = ({ id }) => ok(id);
    await vi.advanceTimersByTimeAsync(5000);
    expect(told.slice(1)).toEqual([[value(1, 1), value(2, 2)]]);
  });

  it("keeps a value gone that the new stream said is gone, also when that stream ends before the rest", async () => {
    await reopened();
    const notFound = { ok: false, error: "deleted", code: "not-found" } as const;
    const offline = { ok: false, error: "offline", code: "unavailable" } as const;
    // A failure with no value after the clear still has none.
    watchDaemon.streams[1]?.say([{ id: 1, refused: false, result: notFound, cleared: true }]);
    watchDaemon.streams[1]?.say([{ id: 1, refused: false, result: offline }]);
    watchDaemon.streams[1]?.end(new ConnectError("gone", Code.Unavailable));
    await settled();
    const gone = { ok: false, error: "gone", code: "unavailable" };
    // At once, as only the window knows of it.
    expect(told).toEqual([[{ id: 1, result: gone, cleared: true }]]);
  });

  it("keeps a value gone across any number of new streams before the rest answer", async () => {
    await reopened();
    const notFound = { ok: false, error: "deleted", code: "not-found" } as const;
    watchDaemon.streams[1]?.say([{ id: 1, refused: false, result: notFound, cleared: true }]);
    await settled();
    for (const stream of [2, 3]) {
      feeds.setHidden(true, 0);
      feeds.setHidden(false, 0);
      await settled();
      expect(watchDaemon.streams).toHaveLength(stream + 1);
    }
    expect(told).toEqual([]);
    watchDaemon.streams[3]?.end(new ConnectError("gone", Code.Unavailable));
    await settled();
    const gone = { ok: false, error: "gone", code: "unavailable" };
    // At once, as only the window knows of it.
    expect(told).toEqual([[{ id: 1, result: gone, cleared: true }]]);
  });

  it.each([
    ["is still gone when the rest answer", [[2, "new"]], [{ id: 1, result: { ok: false, error: "deleted", code: "not-found" }, cleared: true }, value(2, "new")]],
    ["came again", [[1, "made again"], [2, "new"]], [value(1, "made again"), value(2, "new")]],
  ] as const)("tells a value gone on a stream before as the next one says: one that %s", async (_, values, expected) => {
    await reopened();
    const notFound = { ok: false, error: "deleted", code: "not-found" } as const;
    watchDaemon.streams[1]?.say([{ id: 1, refused: false, result: notFound, cleared: true }]);
    await settled();
    feeds.setHidden(true, 0);
    feeds.setHidden(false, 0);
    await settled();
    await say(2, ...values);
    await vi.advanceTimersByTimeAsync(250);
    expect(told).toEqual([expected]);
  });

  it("brings back a value that came again after it was gone", async () => {
    await reopened();
    const notFound = { ok: false, error: "deleted", code: "not-found" } as const;
    watchDaemon.streams[1]?.say([{ id: 1, refused: false, result: notFound, cleared: true }]);
    await say(1, [1, "made again"], [2, "new"]);
    expect(told).toEqual([[value(1, "made again"), value(2, "new")]]);
  });
});

it("says with the values of a change which watches have theirs still to come", async () => {
  add(1, 2, 3);
  await settled();
  watchDaemon.streams[0]?.say([{ id: 1, ...ok("a") }], [2, 4]);
  await settled();
  // Only of the page's own watches.
  expect([told, later]).toEqual([[[{ id: 1, result: { ok: true, data: "a" } }]], [[2]]]);
});

it("hands on the last value beside a failure, and that a value was cleared", async () => {
  add(1, 2);
  await settled();
  const offline = { ok: false, error: "offline", code: "unavailable" } as const;
  watchDaemon.streams[0]?.say([{ id: 1, refused: false, result: { ...offline, data: "a" } }, { id: 2, refused: false, result: offline, cleared: true }]);
  await settled();
  expect(told).toEqual([[{ id: 1, result: { ...offline, data: "a" } }, { id: 2, result: offline, cleared: true }]]);
});

it("opens another stream when a change fails, and says nothing of it", async () => {
  watchFakes.changePageWatches.mockRejectedValueOnce(new Error("gone"));
  watchDaemon.answer = ({ id }) => ok(id);
  add(1);
  await settled();
  add(2);
  await vi.advanceTimersByTimeAsync(5000);
  expect(watchDaemon.opened).toEqual([[1], [1, 2]]);
  expect(told).toEqual([[{ id: 1, result: { ok: true, data: 1 } }], [1, 2].map(id => ({ id, result: { ok: true, data: id } }))]);
});

it("ends a watch that is refused, and tries one that is unavailable again", async () => {
  watchDaemon.answer = ({ id }) => id === 3 ? ok(3) : failed(id === 1 ? "failed" : "unavailable");
  add(1, 2, 3);
  await settled();
  expect(told).toEqual([[
    { id: 1, result: { ok: false, error: "failed", code: "failed" }, ended: true },
    { id: 2, result: { ok: false, error: "unavailable", code: "unavailable" } },
    { id: 3, result: { ok: true, data: 3 } },
  ]]);
  expect([1, 2, 3].map(id => watches.has(id))).toEqual([false, true, true]);
  watchDaemon.answer = ({ id }) => ok(id);
  await vi.advanceTimersByTimeAsync(5000);
  expect(told.slice(1)).toEqual([[{ id: 2, result: { ok: true, data: 2 } }]]);
  expect(watchDaemon.changes).toEqual([{ start: [2], end: [] }]);
  // One that the page ends meanwhile is not tried again.
  watchDaemon.answer = () => failed("unavailable");
  add(4);
  await settled();
  watches.remove(4);
  const { length } = watchDaemon.changes;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(watchDaemon.changes.slice(length).flatMap(c => c.start)).toEqual([]);
});

it("ends them all when the page may watch nothing any more", async () => {
  add(1, 2);
  await settled();
  watchDaemon.streams[0]?.end(new ConnectError("no", Code.PermissionDenied));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(told).toEqual([[1, 2].map(id => ({ id, result: { ok: false, code: "untrusted", error: "not trusted" }, ended: true }))]);
  expect(watchDaemon.streams).toHaveLength(1);
  expect(watches.has(1)).toBe(false);
});

it("has room for a thousand, and says so to one more", async () => {
  add(...Array.from({ length: 1001 }, (_, i) => i + 1));
  expect(told).toEqual([[{ id: 1001, ended: true, result: { ok: false, code: "too-many", error: expect.stringContaining("1000 watches") as string } }]]);
  await settled();
  expect(watchDaemon.streams[0]?.watches.size).toBe(1000);
});

describe("the number that an action's reply brought", () => {
  async function watching() {
    watchDaemon.answer = ({ id }) => ok(id);
    add(1);
    await settled();
    const session = watches.settleSession();
    if (!session) throw new Error("no stream to settle");
    return session;
  }

  it("is waited for in place of asking, and within what is left of the page's wait", async () => {
    const session = await watching();
    let done = false;
    void watches.settled(Date.now(), undefined, { session, number: (watchDaemon.streams[0]?.number ?? 0) + 1 }).then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    // The daemon has spent up to a second of it already: the page waits the rest, not all of it.
    await vi.advanceTimersByTimeAsync(1);
    expect(done).toBe(true);
    expect(watchFakes.settlePageWatches).not.toHaveBeenCalled();
  });

  it("holds only for its own stream: for another the daemon is asked, as without one", async () => {
    await watching();
    watchDaemon.settle = ({ number }) => number;
    await watches.settled(Date.now(), undefined, { session: "another", number: 99 });
    expect(watchFakes.settlePageWatches).toHaveBeenCalledOnce();
  });
});
