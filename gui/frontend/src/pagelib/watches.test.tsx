import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Profiler, StrictMode, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";
import type { Bridge } from "./bridge";

// jsdom has no fonts, which a capture waits for. These are never ready, so none reports a paint.
Object.defineProperty(document, "fonts", { value: { ready: new Promise(() => undefined) } });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], theme: {} };
const args = { repo: "o/r", number: 4 };
const settled = () => Promise.resolve();

/** A connected page, with the numbers that its watches have now. */
async function open(extra: object = {}) {
  const sdk = await load();
  sdk.deliver("snapshot", { ...snap, ...extra });
  return sdk;
}

async function load() {
  const sdk = await loadSDK();
  const ids = () => sdk.sent("watchResource").map(m => m.id as number);
  const say = (...values: [id: number | undefined, data: unknown][]) => { sdk.deliver("resource", { values: values.map(([id, data]) => ({ id, result: { ok: true, data } })) }); };
  /** One message whose change the watches `later` have still to show. */
  const sayBefore = (later: (number | undefined)[], ...values: [id: number | undefined, data: unknown][]) => {
    sdk.deliver("resource", { values: values.map(([id, data]) => ({ id, result: { ok: true, data } })), later });
  };
  const fail = (id: number | undefined, code: string, more: { data?: unknown; ended?: true; cleared?: true } = {}) => {
    const { data, ...rest } = more;
    sdk.deliver("resource", { values: [{ id, result: { ok: false, error: code, code, ...(data !== undefined && { data }) }, ...rest }] });
  };
  const watch = (listener: (value: unknown) => void, of: object = args, select?: string[]) => sdk.view.watch("pr.detail", of as typeof args, listener, { select } as never);
  return { ...sdk, ids, say, sayBefore, fail, watch };
}

it("has one watch for the same resource, arguments and fields, and ends it with its last listener", async () => {
  const { ids, say, sent, watch } = await open();
  const a = vi.fn(), b = vi.fn(), other = vi.fn();
  const stops = [
    watch(a), watch(b, { number: 4, repo: "o/r" }),
    watch(other, args, ["body", "title"]), watch(other, args, ["title", "body", "title"]), watch(other, args, []),
  ];
  expect(ids()).toEqual([1, 2]);
  expect(sent("watchResource")[1]).toMatchObject({ args, select: ["body", "title"] });
  say([1, { body: "x" }]);
  expect(a.mock.calls).toEqual([[{ ok: true, data: { body: "x" } }]]);
  expect(b.mock.calls[0]?.[0]).toBe(a.mock.calls[0]?.[0]);
  expect(other).toHaveBeenCalledOnce();
  stops[0]?.();
  stops[0]?.();
  stops[4]?.();
  await settled();
  expect(sent("unwatchResource")).toEqual([]);
  stops[1]?.();
  await settled();
  expect(sent("unwatchResource")).toEqual([expect.objectContaining({ id: 1 })]);
  watch(a);
  expect(ids()).toEqual([1, 2, 3]);
});

it("gives who joins the current value at once, and only to them", async () => {
  const { say, watch } = await open();
  const first = vi.fn(), second = vi.fn(), gone = vi.fn();
  watch(first);
  say([1, "now"]);
  watch(second);
  watch(gone)();
  expect(second).not.toHaveBeenCalled(); // as for a first value, the caller has what ends the watch
  await settled();
  expect(second.mock.calls).toEqual([[{ ok: true, data: "now" }]]);
  expect(first).toHaveBeenCalledOnce();
  expect(gone).not.toHaveBeenCalled();
});

it("has all values of a message in place before anybody hears of one, whoever throws", async () => {
  const { say, watch, view } = await open();
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  const seen: unknown[] = [];
  const { watchKey, watched } = view as unknown as Bridge;
  const title = watched(watchKey("pr.detail", args, ["title"]));
  title.subscribe(() => {});
  watch(() => { throw new Error("author"); });
  // Reads, while it hears of its own value, what a component of other fields would draw.
  watch(() => { seen.push(title.get().data); });
  say([2, { title: "a", body: "a" }], [1, { title: "a" }]);
  say([2, { title: "b", body: "a" }], [1, { title: "b" }]);
  expect(seen).toEqual([{ title: "a" }, { title: "b" }]);
  expect(reported).toHaveBeenCalledTimes(2);
  vi.unstubAllGlobals();
});

it("draws what one message changes in one commit, with one object, and nothing for what did not change", async () => {
  const { useResource, say, ids } = await open();
  const commit = vi.fn(), drew = vi.fn<(name: string, data: unknown) => void>();
  function Row({ name, select }: { name: string; select?: string[] }) {
    drew(name, useResource("pr.detail", args, select as never).data);
    return null;
  }
  const drawn = () => { const rows = drew.mock.calls; drew.mockClear(); return rows; };
  render(
    <Profiler id="page" onRender={commit}>
      <Row name="a" /><Row name="b" /><Row name="title" select={["title"]} /><Row name="state" select={["state"]} />
    </Profiler>,
  );
  const [whole, title, state] = ids();
  say([whole, { title: "1", state: "open" }], [title, { title: "1" }], [state, { state: "open" }]);
  drawn();
  commit.mockClear();
  say([whole, { title: "2", state: "open" }], [title, { title: "2" }]);
  const rows = drawn();
  expect(rows).toEqual([["a", { title: "2", state: "open" }], ["b", { title: "2", state: "open" }], ["title", { title: "2" }]]);
  expect(rows[0]?.[1]).toBe(rows[1]?.[1]);
  expect(commit).toHaveBeenCalledOnce();
  // Said again, as after a time behind another tab.
  say([whole, { title: "2", state: "open" }], [title, { title: "2" }]);
  expect(drawn()).toEqual([]);
});

it("draws a component that mounts later with the value that is there, and disturbs no other", async () => {
  const { useResource, say, sent } = await open();
  const first = renderHook(() => useResource("pr.detail", args));
  say([1, { title: "a" }]);
  const held = first.result.current;
  const states: unknown[] = [];
  const later = renderHook(() => { const state = useResource("pr.detail", { number: 4, repo: "o/r" }); states.push(state); return state; });
  expect(states).toEqual([held]);
  later.unmount();
  await settled();
  expect(first.result.current).toBe(held);
  expect(sent("watchResource")).toHaveLength(1);
  expect(sent("unwatchResource")).toEqual([]);
});

it("keeps the watches through StrictMode and through a list in another order", async () => {
  const { useResource, sent } = await open();
  const Row = ({ n }: { n: number }) => { useResource("pr.detail", { ...args, number: n }); return null; };
  // The key has the place, so every row is mounted anew.
  const List = ({ of }: { of: number[] }): ReactNode => of.map((n, i) => <Row key={`${String(i)} ${String(n)}`} n={n} />);
  const list = render(<StrictMode><List of={[1, 2, 3]} /></StrictMode>);
  await settled();
  list.rerender(<StrictMode><List of={[3, 1, 2]} /></StrictMode>);
  await settled();
  expect(sent("watchResource").map(m => (m.args as { number: number }).number)).toEqual([1, 2, 3]);
  expect(sent("unwatchResource")).toEqual([]);
  list.unmount();
  await settled();
  expect(sent("unwatchResource")).toHaveLength(3);
});

it("asks again for a watch that the host gave up, once somebody else wants it", async () => {
  const { useResource, ids, say, fail, watch } = await open();
  const first = renderHook(() => useResource("pr.detail", args));
  say([1, "a"]);
  fail(1, "failed", { ended: true });
  // Nobody follows the value any more.
  expect(first.result.current).toEqual({ loading: false, error: "failed", code: "failed" });
  const listener = vi.fn();
  watch(listener);
  expect(ids()).toEqual([1, 2]);
  say([2, "a"]);
  expect(listener.mock.calls).toEqual([[{ ok: true, data: "a" }]]);
  expect(first.result.current).toEqual({ loading: false, data: "a" });
});

it("shows the last value beside a failure until that is cleared, and hands both to whoever comes later", async () => {
  const { useResource, ids, say, fail, watch } = await open();
  const { result } = renderHook(() => useResource("pr.detail", args));
  const heard = vi.fn();
  watch(heard);
  const last = () => heard.mock.calls.at(-1)?.[0] as unknown;
  say([ids()[0], { title: "a" }]);
  const { data } = result.current;

  // As the daemon has it, and as this window says it while the daemon is away.
  for (const more of [{ data: { title: "a" } }, {}]) {
    fail(ids()[0], "unavailable", more);
    expect(result.current).toEqual({ loading: false, data: { title: "a" }, error: "unavailable", code: "unavailable" });
    expect(result.current.data).toBe(data);
    expect(last()).toEqual({ ok: false, error: "unavailable", code: "unavailable", data: { title: "a" } });
  }
  const joined = vi.fn();
  watch(joined);
  expect(renderHook(() => useResource("pr.detail", args)).result.current).toBe(result.current);
  await settled();
  expect(joined.mock.calls).toEqual([[last()]]);

  // The daemon may say the last failure alone, so it says itself that there is no value.
  fail(ids()[0], "unavailable", { cleared: true });
  const none = { loading: false, error: "unavailable", code: "unavailable" };
  expect(result.current).toEqual(none);
  expect(last()).toEqual({ ok: false, error: "unavailable", code: "unavailable" });
  fail(ids()[0], "unavailable");
  expect(result.current).toEqual(none);
  say([ids()[0], { title: "a" }]);
  expect(result.current).toEqual({ loading: false, data: { title: "a" } });
});

it("has what was missed if it begins with a failure", async () => {
  const { useResource, ids, fail } = await open();
  const { result } = renderHook(() => useResource("pr.detail", args));
  fail(ids()[0], "unavailable", { data: "a" });
  expect(result.current).toEqual({ loading: false, data: "a", error: "unavailable", code: "unavailable" });
});

it("has nothing of another target beside a failure", async () => {
  const { useResource, ids, say, fail, deliver, view } = await open();
  const { result } = renderHook(() => useResource("pr.detail", args));
  say([ids()[0], "a"]);
  deliver("snapshot", { ...snap, instance: "other" });
  await act(() => vi.waitFor(() => { expect(view.getSnapshot()?.instance).toBe("other"); expect(ids()).toHaveLength(2); }));
  act(() => { fail(ids()[1], "unavailable"); });
  expect(result.current).toEqual({ loading: false, error: "unavailable", code: "unavailable" });
});

it("takes the first value of each watch for a picture, and no other", async () => {
  const { useResource, say } = await open({ capture: true });
  const { result } = renderHook(() => useResource("pr.detail", args));
  say([1, "first"]);
  say([1, "second"]);
  expect(result.current.data).toBe("first");
});

it("has room for a thousand watches, tells one more, and has room again once some ended", async () => {
  const { watch, useResource, sent } = await open();
  const stops = Array.from({ length: 1000 }, (_, number) => watch(() => {}, { ...args, number }));
  const refused = vi.fn();
  watch(refused, { ...args, number: 1000 });
  expect(refused).not.toHaveBeenCalled(); // never before it returned
  await settled();
  const error = expect.stringContaining("already has 1000 watches") as string;
  expect(refused.mock.calls).toEqual([[{ ok: false, code: "too-many", error }]]);
  const { result } = renderHook(() => useResource("pr.detail", { ...args, number: 1001 }));
  expect(result.current).toEqual({ loading: false, code: "too-many", error });
  // One more listener of a watch that there is needs no room.
  watch(refused, { ...args, number: 1 });
  await settled();
  expect(refused).toHaveBeenCalledOnce();
  expect(sent("watchResource")).toHaveLength(1000);
  // In the same task the host hears of the end first.
  stops[0]?.();
  watch(refused, { ...args, number: 1000 });
  await settled();
  expect(refused).toHaveBeenCalledOnce();
  expect(sent("unwatchResource")).toEqual([expect.objectContaining({ id: 1 })]);
});

it("refuses arguments that are no JSON", async () => {
  const { watch, sent } = await open();
  const listener = vi.fn();
  watch(listener, { number: 4n });
  await settled();
  expect(listener.mock.calls).toEqual([[{ ok: false, code: "invalid", error: "the arguments of pr.detail are not JSON" }]]);
  expect(sent("watchResource")).toEqual([]);
});

const threadSnap = { reads: ["thread.list", "thread.get"] };

it("puts the active and the archived threads together, with an archived one once while it is in both", async () => {
  const { useThreads, ids, say, sent } = await open(threadSnap);
  const { result } = renderHook(useThreads);
  const other = renderHook(useThreads);
  expect(sent("watchResource").map(m => m.args)).toEqual([{ limit: 1000 }, { limit: 1000, onlyArchived: true }]);
  const [active, archived] = ids();
  say([active, { items: [{ id: "b" }, { id: "a" }], more: false, total: 2 }]);
  expect(result.current).toBeNull();
  say([archived, { items: [{ id: "c" }], more: false, total: 1 }]);
  expect(result.current?.items.map(t => t.id)).toEqual(["b", "a", "c"]);
  expect(result.current).toMatchObject({ more: false, total: 3 });
  expect(other.result.current?.items[0]).toBe(result.current?.items[0]);
  say([archived, { items: [{ id: "a", archivedAt: "now" }, { id: "c" }], more: false, total: 2 }]);
  expect(result.current?.items).toEqual([{ id: "b" }, { id: "a", archivedAt: "now" }, { id: "c" }]);
  other.unmount();
  expect(result.current?.items).toHaveLength(3);
  // More archived ones than one list has: the page is told that it lacks some.
  say([archived, { items: [{ id: "c" }], more: true, total: 1001 }]);
  expect(result.current).toMatchObject({ more: true, total: 1003 });
});

it.each(["active", "archived"] as const)("keeps one row and one count for a thread that moves, when the %s list hears of it first", async (list) => {
  const { useThreads, ids, say, sayBefore } = await open(threadSnap);
  const { result } = renderHook(useThreads);
  const [active, archived] = ids();
  const row = { id: "a", name: "One" }, moved = { ...row, archivedAt: "2026-12-15T10:00:00Z" };
  const of = (...items: object[]) => ({ items, more: false, total: items.length });
  say([active, of(row)], [archived, of()]);
  expect(result.current).toEqual({ items: [row], more: false, total: 1 });
  const left: [number | undefined, unknown] = [active, of()], came: [number | undefined, unknown] = [archived, of(moved)];
  const [first, second] = list === "active" ? [left, came] : [came, left];
  sayBefore([second[0]], first);
  // Between the two messages it is still one row, the one of the list that spoke last.
  expect(result.current).toEqual({ items: [list === "active" ? row : moved], more: false, total: 1 });
  say(second);
  expect(result.current).toEqual({ items: [moved], more: false, total: 1 });
});

it("lets a thread go that left one list and never came to the other", async () => {
  vi.useFakeTimers();
  try {
    const { useThreads, ids, say, sayBefore, fail } = await open(threadSnap);
    const { result } = renderHook(useThreads);
    const [active, archived] = ids();
    const of = (...items: object[]) => ({ items, more: false, total: items.length });
    say([active, of({ id: "a" }, { id: "b" })], [archived, of()]);
    sayBefore([archived], [active, of({ id: "b" })]);
    // The archived list fails meanwhile: it keeps its value, and says nothing new of the thread.
    fail(archived, "unavailable", { data: of() });
    expect(result.current?.items.map(t => t.id)).toEqual(["b", "a"]);
    await act(() => vi.advanceTimersByTimeAsync(999));
    expect(result.current?.total).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current).toEqual({ items: [{ id: "b" }], more: false, total: 1 });
  } finally {
    vi.useRealTimers();
  }
});

it("drops at once a thread that left one list while the other had nothing still to come", async () => {
  const { useThreads, ids, say } = await open(threadSnap);
  const { result } = renderHook(useThreads);
  const [active, archived] = ids();
  const of = (...items: object[]) => ({ items, more: false, total: items.length });
  say([active, of({ id: "a" }, { id: "b" })], [archived, of({ id: "c" })]);
  // Deleted: the archived list was read for the same change, and is as it was.
  say([active, of({ id: "b" })]);
  expect(result.current).toEqual({ items: [{ id: "b" }, { id: "c" }], more: false, total: 2 });
});

describe("a full list", () => {
  const rows = (from: number, to: number) => Array.from({ length: to - from }, (_, n) => ({ id: "t" + String(from + n) }));
  const list = (items: object[], total: number) => ({ items, more: total > items.length, total });

  it.each([false, true])("has no room for one that a new thread pushed off its end, archived list still to come: %s", async (later) => {
    const { useThreads, ids, say, sayBefore } = await open(threadSnap);
    const { result } = renderHook(useThreads);
    const [active, archived] = ids();
    say([active, list(rows(1, 1001), 1000)], [archived, list([], 0)]);
    sayBefore(later ? [archived] : [], [active, list([{ id: "new" }, ...rows(1, 1000)], 1001)]);
    expect(result.current?.items).toHaveLength(1000);
    expect(result.current).toMatchObject({ more: true, total: 1001 });
  });

  it("keeps the last one when it moves and an older one comes into view", async () => {
    const { useThreads, ids, say, sayBefore } = await open(threadSnap);
    const { result } = renderHook(useThreads);
    const [active, archived] = ids();
    say([active, list(rows(1, 1001), 1001)], [archived, list([], 0)]);
    sayBefore([archived], [active, list(rows(1, 1000).concat({ id: "t1001" }), 1000)]);
    expect(result.current?.items).toHaveLength(1001);
    expect(result.current?.items.at(-1)).toEqual({ id: "t1000" });
    expect(result.current).toMatchObject({ total: 1001 });
    say([archived, list([{ id: "t1000" }], 1)]);
    expect(result.current?.items).toHaveLength(1001);
    expect(result.current).toMatchObject({ total: 1001 });
  });
});

it("has one thread, null until it is known and undefined where there is none", async () => {
  const { useThread, ids, say, fail, deliver, sent } = await load();
  const { result, rerender } = renderHook((id: string | undefined) => useThread(id), { initialProps: undefined as string | undefined });
  expect(result.current).toBeNull(); // the page does not know its target yet
  deliver("snapshot", { ...snap, ...threadSnap });
  expect(result.current).toBeUndefined();
  rerender("a");
  expect(result.current).toBeNull();
  expect(sent("watchResource")[0]).toMatchObject({ command: "thread.get", args: { id: "a" } });
  say([ids()[0], { id: "a", name: "One" }]);
  expect(result.current).toEqual({ id: "a", name: "One" });
  fail(ids()[0], "unavailable");
  expect(result.current).toEqual({ id: "a", name: "One" });
  fail(ids()[0], "not-found", { cleared: true });
  expect(result.current).toBeUndefined();
  // That it cannot be asked for now does not bring it back.
  fail(ids()[0], "unavailable", { cleared: true });
  expect(result.current).toBeNull();
  say([ids()[0], { id: "a", name: "One" }]);
  expect(result.current).toEqual({ id: "a", name: "One" });
  rerender("b");
  expect(result.current).toBeNull();
});
