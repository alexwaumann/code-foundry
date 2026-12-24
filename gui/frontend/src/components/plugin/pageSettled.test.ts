import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchDaemon, watchFakes } from "@/test/pageWatchFakes";
import { PageStreams } from "./pageStreams";
import { PageWatches } from "./pageWatches";

vi.mock("@/api/pageWatches", async () => (await import("@/test/pageWatchFakes")).watchFakes);

/** What the page hears, in order: the values of its watches, and "done" for the result of its action. */
const heard: unknown[] = [];
let feeds: PageStreams;
let watches: PageWatches;
const ok = (data: unknown) => ({ refused: false, result: { ok: true, data } as const });
const add = (...ids: number[]) => { for (const id of ids) watches.add({ id, resource: "file.stat", argsJson: JSON.stringify({ id }) }); };
const pass = (ms = 0) => vi.advanceTimersByTimeAsync(ms);
const say = (stream: number, ...values: [id: number, data: unknown][]) => { watchDaemon.streams[stream]?.say(values.map(([id, data]) => ({ id, ...ok(data) }))); };
/** An action of the page has succeeded. */
const act = () => void watches.settled().then(() => { heard.push("done"); });
const asked = () => watchFakes.settlePageWatches.mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  watchDaemon.reset();
  heard.length = 0;
  feeds = new PageStreams();
  watches = new PageWatches(feeds, {
    open: (session, signal) => watchFakes.watchFrontendResources({}, session, signal),
    tell: values => { heard.push(...values.map(({ id, result }) => `${String(id)}: ${String(result.ok ? result.data : result.error)}`)); },
  });
});
afterEach(() => { watches.clear(); feeds.dispose(); vi.useRealTimers(); });

async function open(...ids: number[]) {
  watchDaemon.answer = () => ok("old");
  add(...ids);
  await pass();
  watchDaemon.answer = undefined;
  heard.length = 0;
}

it("asks the daemon only for what the action changed since it began", async () => {
  await open(1);
  void watches.settled(1234, "thread.pin");
  await pass();
  expect(watchFakes.settlePageWatches).toHaveBeenCalledWith(expect.any(String), expect.any(AbortSignal), 1234, "thread.pin");
});

it("hands on the result after the message that has what the action did, though the daemon's answer comes first", async () => {
  await open(1, 2);
  watchDaemon.settle = ({ number }) => number + 2;
  act();
  await pass();
  say(0, [2, "of something else"]);
  await pass();
  expect(heard).toEqual(["2: of something else"]);
  say(0, [1, "new"], [2, "new"]);
  await pass();
  expect(heard).toEqual(["2: of something else", "1: new", "2: new", "done"]);
  // Everything is there already, and nothing more comes.
  watchDaemon.settle = undefined;
  act();
  await pass();
  expect(heard.at(-1)).toBe("done");
  expect(asked()).toBe(2);
  expect(vi.getTimerCount()).toBe(0);
});

it("costs a page nothing that watches nothing, or has no value yet and no stream", async () => {
  act();
  await pass();
  add(1); // in this task, so its stream is not there
  act();
  await pass();
  expect(heard).toEqual(["done", "done"]);
  expect(asked()).toBe(0);
});

it("does not wait for a daemon without the call (v0.29.0), which an update leaves running", async () => {
  await open(1);
  watchDaemon.settle = () => Promise.reject(new ConnectError("HTTP 404", Code.Unimplemented));
  act();
  await pass();
  expect(heard).toEqual(["done"]);
});

it("has the daemon know of every watch before it asks", async () => {
  await open(1);
  let known!: () => void;
  watchFakes.changePageWatches.mockReturnValueOnce(new Promise(resolve => { known = resolve; }));
  add(2);
  act();
  await pass(100);
  expect(asked()).toBe(0);
  known();
  await pass();
  expect(heard).toEqual(["done"]);
});

it("waits for all that the next stream brings when it loses this one", async () => {
  await open(1, 2);
  watchDaemon.settle = ({ number }) => number + 1;
  act();
  await pass();
  watchDaemon.streams[0]?.end(new ConnectError("gone", Code.Unavailable));
  await pass();
  watchDaemon.settle = undefined;
  heard.length = 0;
  await pass(300); // the next stream is open
  say(1, [1, "new"]);
  await pass(20);
  expect(heard).toEqual([]); // the other may be older (PageWatches.restart)
  say(1, [2, "new"]);
  await pass();
  expect(heard).toEqual(["1: new", "2: new", "done"]);
  expect(asked()).toBe(2);
});

it.each([
  ["a stream that has stopped", () => { watchDaemon.settle = ({ number }) => number + 1; }],
  ["a daemon that does not answer", () => { watchDaemon.settle = () => new Promise(() => {}); }],
  ["a daemon that fails", () => { watchDaemon.settle = () => Promise.reject(new Error("failed")); }],
])("hands on the result all the same after a while with %s", async (_, broken) => {
  await open(1);
  broken();
  act();
  await pass(1400);
  expect(heard).toEqual([]);
  await pass(200);
  expect(heard).toEqual(["done"]);
  say(0, [1, "new"]);
  await pass();
  expect(heard).toEqual(["done", "1: new"]);
  expect(vi.getTimerCount()).toBe(0);
});

it("ends the wait of a page that ends its watches", async () => {
  await open(1, 2);
  watchDaemon.settle = ({ number }) => number + 1;
  act();
  await pass();
  watches.remove(1);
  await pass();
  expect(heard).toEqual([]);
  watches.remove(2);
  await pass();
  expect(heard).toEqual(["done"]);
});
