import { renderHook, act } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { pagePreferences } from "@/api/plugin";
import { notify } from "@/lib/notify";
import { changeShared, readingShared, takeViewShared, useSharedPreferences } from "./sharedPreferences";

vi.mock("@/api/plugin", () => ({ pagePreferences: vi.fn() }));
vi.mock("@/lib/notify", () => ({ notify: vi.fn() }));

/** A surface of its own per test: the values live as long as the window. */
let n = 0;
let a = "";
let b = "";
const writes: { patch: unknown; by: string; done: () => void }[] = [];
const settle = () => act(async () => { await Promise.resolve(); await Promise.resolve(); });

beforeEach(() => {
  n += 1;
  a = `reader/file${String(n)}/file:1:/w/a.ts`;
  b = `reader/file${String(n)}/file:2:/w/b.ts`;
  writes.length = 0;
  vi.mocked(notify).mockReset();
  vi.mocked(pagePreferences).mockReset().mockImplementation((by, _id, change) => new Promise((resolve) => {
    writes.push({ patch: JSON.parse(change?.shared ?? "null"), by, done: () => { resolve({ state: "", shared: "" }); } });
  }));
});

it("reaches every page of the surface at once, and no other surface", () => {
  const [first, second, other] = [a, b, "reader/board/global"].map((key) => renderHook(() => useSharedPreferences(key)).result);
  act(() => { void changeShared(a, "id-a", { wrap: true, split: "side" }); });
  act(() => { void changeShared(b, "id-b", { split: null }); });
  expect(first?.current).toEqual({ wrap: true });
  expect(second?.current).toEqual({ wrap: true });
  expect(other?.current).toEqual({});
});

it("saves one change at a time, then all that came meanwhile, for the page that made the last one", async () => {
  const told: string[] = [];
  const save = (name: string, ...args: Parameters<typeof changeShared>) => { void changeShared(...args).then((r) => { told.push(name + (r.ok ? " saved" : " " + r.code)); }); };
  save("first", a, "id-a", { wrap: true });
  save("second", a, "id-a", { wrap: false, size: 2 });
  save("third", b, "id-b", { split: null });
  expect(writes.map((w) => [w.by, w.patch])).toEqual([[a, { wrap: true }]]);
  writes[0]?.done();
  await settle();
  expect(told).toEqual(["first saved"]);
  expect(writes.slice(1).map((w) => [w.by, w.patch])).toEqual([[b, { wrap: false, size: 2, split: null }]]);
  writes[1]?.done();
  await settle();
  expect(told).toEqual(["first saved", "second saved", "third saved"]);
  void changeShared(a, "id-a", { size: 3 });
  expect(writes).toHaveLength(3);
});

it("takes what the daemon read, unless this window changed the values since", async () => {
  const { result } = renderHook(() => useSharedPreferences(a));
  act(() => { readingShared(a)('{"wrap":true}'); });
  expect(result.current).toEqual({ wrap: true });
  const before = readingShared(b);
  act(() => { void changeShared(a, "id-a", { wrap: false }); });
  const during = readingShared(b);
  writes[0]?.done();
  await settle();
  act(() => { before('{"wrap":true}'); during('{"wrap":true}'); });
  expect(result.current).toEqual({ wrap: false });
  act(() => { readingShared(b)(""); });
  expect(result.current).toEqual({});
});

it("refuses values that are too large together, says so when one cannot be saved, and keeps a page without a binding in memory", async () => {
  const { result } = renderHook(() => useSharedPreferences(a));
  act(() => { void changeShared(a, "id-a", { text: "x".repeat(5000) }); });
  expect(await changeShared(b, "id-b", { more: "é".repeat(2000) })).toMatchObject({ ok: false, code: "too-large" });
  expect(Object.keys(result.current)).toEqual(["text"]);
  writes[0]?.done();
  await settle();
  vi.mocked(pagePreferences).mockRejectedValueOnce(new Error("disk full"));
  expect(await changeShared(a, "id-a", { text: null })).toMatchObject({ ok: false, error: "disk full" });
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not save plugin preferences" }));
  vi.mocked(pagePreferences).mockClear();
  let unkept: Awaited<ReturnType<typeof changeShared>> | undefined;
  await act(async () => { unkept = await changeShared(a, undefined, { wrap: true }); });
  expect(unkept).toMatchObject({ ok: false, code: "unavailable" });
  expect(result.current).toEqual({ wrap: true });
  expect(pagePreferences).not.toHaveBeenCalled();
});

it("takes what a view brought, unless this window changed the values after its stream opened or is saving them", async () => {
  const { result } = renderHook(() => useSharedPreferences(a));
  const opened = performance.now();
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: opened }); });
  expect(result.current).toEqual({ wrap: true });
  // Split, changed in another tab of the surface after the stream opened: the view may not have it.
  act(() => { void changeShared(b, "id-b", { split: "side" }); });
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: opened }); });
  expect(result.current).toEqual({ wrap: true, split: "side" });
  // A stream opened while the change is on its way, nor one after it, as long as it is.
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: performance.now() }); });
  expect(result.current).toEqual({ wrap: true, split: "side" });
  writes[0]?.done();
  await settle();
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: opened }); });
  expect(result.current).toEqual({ wrap: true, split: "side" });
  // A stream that opened after it was saved: the daemon's record is the one.
  act(() => { takeViewShared(a, { state: "", shared: '{"split":"side"}', since: performance.now() }); });
  expect(result.current).toEqual({ split: "side" });
});

it("takes a later stream's record when it is what an earlier view brought, after this window changed it", async () => {
  const { result } = renderHook(() => useSharedPreferences(a));
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: performance.now() }); });
  act(() => { void changeShared(a, "id-a", { wrap: false }); });
  writes[0]?.done();
  await settle();
  expect(result.current).toEqual({ wrap: false });
  // Another client put the record back as the first view had it: a stream opened since says so.
  act(() => { takeViewShared(a, { state: "", shared: '{"wrap":true}', since: performance.now() }); });
  expect(result.current).toEqual({ wrap: true });
});

// Each page of the surface is told of a change of them: going on to another target, whose read
// says what the window has, tells none of them anything.
it("keeps the values as they are when a read or a view says the same", () => {
  const values = renderHook(() => useSharedPreferences(a)).result;
  act(() => { readingShared(a)('{"wrap":true}'); });
  const first = values.current;
  expect(first).toEqual({ wrap: true });
  act(() => { readingShared(b)('{"wrap":true}'); });
  act(() => { takeViewShared(b, { state: "", shared: '{"wrap":true}', since: performance.now() }); });
  expect(values.current).toBe(first);
  act(() => { readingShared(b)('{"wrap":false}'); });
  expect(values.current).toEqual({ wrap: false });
});
