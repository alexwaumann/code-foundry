import { act, cleanup, render, renderHook } from "@testing-library/react";
import { Profiler, StrictMode, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { loadSDK } from "./testSDK";
import { injected } from "./bridge";

// jsdom has no fonts, which a capture waits for. These are never ready, so none reports a paint.
Object.defineProperty(document, "fonts", { value: { ready: new Promise(() => undefined) } });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = { instance: "demo", version: 1, reads: ["pr.get"], commands: [], actions: [], theme: {} };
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
  const ids = () => sdk.sent("watch").map(m => m.id as number);
  const say = (...values: [id: number | undefined, data: unknown][]) => { sdk.deliver("resource", { values: values.map(([id, data]) => ({ id, result: { ok: true, data } })) }); };
  /** One message whose change the watches `later` have still to show. */
  const sayBefore = (later: (number | undefined)[], ...values: [id: number | undefined, data: unknown][]) => {
    sdk.deliver("resource", { values: values.map(([id, data]) => ({ id, result: { ok: true, data } })), later });
  };
  const fail = (id: number | undefined, code: string, more: { data?: unknown; ended?: true; cleared?: true } = {}) => {
    const { data, ...rest } = more;
    sdk.deliver("resource", { values: [{ id, result: { ok: false, error: code, code, ...(data !== undefined && { data }) }, ...rest }] });
  };
  const watch = (listener: (value: unknown) => void, of: object = args, select?: string[]) => sdk.view.watch("pr.get", of, listener, { select } as never);
  return { ...sdk, ids, say, sayBefore, fail, watch };
}

it("has one watch for the same resource, arguments and fields, and ends it with its last listener", async () => {
  const { ids, say, sent, watch } = await open();
  const a = vi.fn(), b = vi.fn(), other = vi.fn();
  const stops = [
    watch(a), watch(b, { number: 4, repo: "o/r" }),
    watch(other, args, ["body", "title"]), watch(other, args, ["title", "body", "title"]), watch(other, args, []),
  ];
  // The watches of a task go at its end, together.
  await settled();
  expect(ids()).toEqual([1, 2]);
  expect(sent("watch")[1]).toMatchObject({ args, select: ["body", "title"] });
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
  await settled();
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
  const { say, watch } = await open();
  const reported = vi.fn();
  vi.stubGlobal("reportError", reported);
  const seen: unknown[] = [];
  const { watchKey, watched } = injected().sdk;
  const title = watched(watchKey("pr.get", args, ["title"]));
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
    drew(name, useResource("pr.get", args, { select } as never).data);
    return null;
  }
  const drawn = () => { const rows = drew.mock.calls; drew.mockClear(); return rows; };
  render(
    <Profiler id="page" onRender={commit}>
      <Row name="a" /><Row name="b" /><Row name="title" select={["title"]} /><Row name="state" select={["state"]} />
    </Profiler>,
  );
  await settled();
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
  const first = renderHook(() => useResource("pr.get", args));
  say([1, { title: "a" }]);
  const held = first.result.current;
  const states: unknown[] = [];
  const later = renderHook(() => { const state = useResource("pr.get", { number: 4, repo: "o/r" }); states.push(state); return state; });
  expect(states).toEqual([held]);
  later.unmount();
  await settled();
  expect(first.result.current).toBe(held);
  expect(sent("watch")).toHaveLength(1);
  expect(sent("unwatchResource")).toEqual([]);
});

it("keeps the watches through StrictMode and through a list in another order", async () => {
  const { useResource, sent } = await open();
  const Row = ({ n }: { n: number }) => { useResource("pr.get", { ...args, number: n }); return null; };
  // The key has the place, so every row is mounted anew.
  const List = ({ of }: { of: number[] }): ReactNode => of.map((n, i) => <Row key={`${String(i)} ${String(n)}`} n={n} />);
  const list = render(<StrictMode><List of={[1, 2, 3]} /></StrictMode>);
  await settled();
  list.rerender(<StrictMode><List of={[3, 1, 2]} /></StrictMode>);
  await settled();
  expect(sent("watch").map(m => (m.args as { number: number }).number)).toEqual([1, 2, 3]);
  expect(sent("unwatchResource")).toEqual([]);
  list.unmount();
  await settled();
  expect(sent("unwatchResource")).toHaveLength(3);
});

it("asks again for a watch that the host gave up, once somebody else wants it", async () => {
  const { useResource, ids, say, fail, watch } = await open();
  const first = renderHook(() => useResource("pr.get", args));
  await settled();
  say([1, "a"]);
  fail(1, "failed", { ended: true });
  // Nobody follows the value any more.
  expect(first.result.current).toEqual({ loading: false, error: "failed", code: "failed" });
  const listener = vi.fn();
  watch(listener);
  await settled();
  expect(ids()).toEqual([1, 2]);
  say([2, "a"]);
  expect(listener.mock.calls).toEqual([[{ ok: true, data: "a" }]]);
  expect(first.result.current).toEqual({ loading: false, data: "a" });
});

it("shows the last value beside a failure until that is cleared, and hands both to whoever comes later", async () => {
  const { useResource, ids, say, fail, watch } = await open();
  const { result } = renderHook(() => useResource("pr.get", args));
  const heard = vi.fn();
  watch(heard);
  await settled();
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
  expect(renderHook(() => useResource("pr.get", args)).result.current).toBe(result.current);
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
  const { result } = renderHook(() => useResource("pr.get", args));
  await settled();
  fail(ids()[0], "unavailable", { data: "a" });
  expect(result.current).toEqual({ loading: false, data: "a", error: "unavailable", code: "unavailable" });
});

it("has nothing of another target beside a failure", async () => {
  const { useResource, ids, say, fail, deliver, view } = await open();
  const { result } = renderHook(() => useResource("pr.get", args));
  await settled();
  say([ids()[0], "a"]);
  deliver("snapshot", { ...snap, instance: "other" });
  await act(() => vi.waitFor(() => { expect(view.getSnapshot()?.instance).toBe("other"); expect(ids()).toHaveLength(2); }));
  act(() => { fail(ids()[1], "unavailable"); });
  expect(result.current).toEqual({ loading: false, error: "unavailable", code: "unavailable" });
});

it("gives a component of the new view what a watch had, after a move to another view of its family in the tab (kept), and nothing after any other", async () => {
  for (const kept of [true, false]) {
    const { useResource, ids, say, deliver, view } = await open();
    const before = renderHook(() => useResource("pr.get", args));
    await settled();
    say([ids()[0], "a"]);
    deliver("snapshot", { ...snap, instance: "other", ...(kept && { kept: true }) });
    await act(() => vi.waitFor(() => { expect(view.getSnapshot()?.instance).toBe("other"); expect(ids()).toHaveLength(2); }));
    // The view that the move shows mounts its own, before the new number has an answer.
    const after = renderHook(() => useResource("pr.get", args));
    expect(after.result.current).toEqual(kept ? { loading: false, data: "a" } : { loading: true });
    expect(before.result.current.data).toBe("a");
    act(() => { say([ids()[1], "b"]); });
    expect(after.result.current).toEqual({ loading: false, data: "b" });
    cleanup();
  }
});

it("asks again for every watch when another body takes the document over at the target it had, keeping what each said", async () => {
  const { useResource, ids, say, deliver, sent } = await open();
  const { result } = renderHook(() => useResource("pr.get", args));
  await settled();
  say([ids()[0], "a"]);
  deliver("snapshot", { ...snap, taken: true });
  await act(() => vi.waitFor(() => { expect(ids()).toHaveLength(2); }));
  expect(sent("unwatchResource")).toEqual([]);
  expect(result.current).toEqual({ loading: false, data: "a" });
  act(() => { say([ids()[1], "b"]); });
  expect(result.current).toEqual({ loading: false, data: "b" });
  // Only the first snapshot of the body says so.
  deliver("snapshot", { ...snap, version: snap.version + 1 });
  await settled();
  expect(ids()).toHaveLength(2);
});

it("takes the first value of each watch for a picture, and no other", async () => {
  const { useResource, say } = await open({ capture: true });
  const { result } = renderHook(() => useResource("pr.get", args));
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
  const { result } = renderHook(() => useResource("pr.get", { ...args, number: 1001 }));
  expect(result.current).toEqual({ loading: false, code: "too-many", error });
  // One more listener of a watch that there is needs no room.
  watch(refused, { ...args, number: 1 });
  await settled();
  expect(refused).toHaveBeenCalledOnce();
  expect(sent("watch")).toHaveLength(1000);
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
  expect(listener.mock.calls).toEqual([[{ ok: false, code: "invalid", error: "the arguments of pr.get are not JSON" }]]);
  expect(sent("watch")).toEqual([]);
});
