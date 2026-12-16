import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { PageStreams } from "./pageStreams";
import { PageWatches, type WatchTold } from "./pageWatches";

vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);

const told: WatchTold[][] = [];
let feeds: PageStreams;
let watches: PageWatches;
const ok = (data: unknown) => ({ refused: false, result: { ok: true, data } as const });
const failed = (code: "failed" | "unavailable") => ({ refused: true, result: { ok: false, error: code, code } as const });
const add = (...ids: number[]) => { for (const id of ids) watches.add({ id, resource: "file.stat", argsJson: JSON.stringify({ id }) }); };
const settled = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  watchDaemon.reset();
  told.length = 0;
  feeds = new PageStreams();
  watches = new PageWatches(feeds, {
    open: (session, signal) => watchFakes.watchFrontendResources({}, session, signal),
    tell: values => { told.push(values); },
    lost: err => ConnectError.from(err).code === Code.PermissionDenied ? { ok: false, revoked: true, error: "untrusted" } : null,
  });
});
afterEach(() => { watches.clear(); feeds.dispose(); vi.useRealTimers(); });

it("has one stream for all watches, and tells what came together together", async () => {
  watchDaemon.answer = ({ id }) => ok(id);
  add(1, 2, 3);
  await settled();
  expect(watchDaemon.changes).toEqual([{ start: [1, 2, 3], end: [] }]);
  expect(told).toEqual([[1, 2, 3].map(id => ({ id, result: { ok: true, data: id } }))]);
  // While one change is on its way the next ones wait, and go as one.
  add(4);
  watches.remove(1);
  add(5);
  watches.remove(5);
  add(6);
  await settled();
  expect(watchDaemon.changes.slice(1)).toEqual([{ start: [4], end: [] }, { start: [6], end: [1] }]);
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

it("starts every watch again on another stream", async () => {
  watchDaemon.answer = ({ id }) => ok(id);
  add(1, 2);
  await settled();
  watches.remove(1);
  watchDaemon.streams[0]?.end(new ConnectError("gone", Code.Unavailable));
  await settled();
  expect(told.at(-1)).toEqual([{ id: 2, result: { ok: false, error: "gone", code: "unavailable" } }]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(watchDaemon.streams).toHaveLength(2);
  expect([...watchDaemon.streams[1]?.watches.keys() ?? []]).toEqual([2]);
  expect(told.at(-1)).toEqual([{ id: 2, result: { ok: true, data: 2 } }]);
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
  await vi.advanceTimersByTimeAsync(5000);
  expect(watchDaemon.streams).toHaveLength(2);
  expect(told).toEqual([[{ id: 1, result: { ok: true, data: 1 } }]]);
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
  expect(watchDaemon.changes.slice(1)).toEqual([{ start: [2], end: [] }]);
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
  expect(told).toEqual([[1, 2].map(id => ({ id, result: { ok: false, revoked: true, error: "untrusted" }, ended: true }))]);
  expect(watchDaemon.streams).toHaveLength(1);
  expect(watches.has(1)).toBe(false);
});

it("has room for a thousand, and says so to one more", async () => {
  add(...Array.from({ length: 1001 }, (_, i) => i + 1));
  expect(told).toEqual([[{ id: 1001, ended: true, result: { ok: false, code: "too-many", error: expect.stringContaining("1000 watches") as string } }]]);
  await settled();
  expect(watchDaemon.streams[0]?.watches.size).toBe(1000);
});
