import { renderHook, act } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { pagePreferences } from "@/api/plugin";
import { notify } from "@/lib/notify";
import { changeShared, readingShared, useSharedPreferences } from "./sharedPreferences";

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
