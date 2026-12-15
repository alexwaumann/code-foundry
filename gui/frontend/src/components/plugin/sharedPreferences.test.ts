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
  act(() => { expect(changeShared(a, "id-a", { wrap: true, split: "side" })).toBe(true); });
  act(() => { changeShared(b, "id-b", { split: null }); });
  expect(first?.current).toEqual({ wrap: true });
  expect(second?.current).toEqual({ wrap: true });
  expect(other?.current).toEqual({});
});

it("saves one change at a time, then all that came meanwhile, for the page that made the last one", async () => {
  changeShared(a, "id-a", { wrap: true });
  changeShared(a, "id-a", { wrap: false, size: 2 });
  changeShared(b, "id-b", { split: null });
  expect(writes.map((w) => [w.by, w.patch])).toEqual([[a, { wrap: true }]]);
  writes[0]?.done();
  await settle();
  expect(writes.slice(1).map((w) => [w.by, w.patch])).toEqual([[b, { wrap: false, size: 2, split: null }]]);
  writes[1]?.done();
  await settle();
  changeShared(a, "id-a", { size: 3 });
  expect(writes).toHaveLength(3);
});

it("takes what the daemon read, unless this window changed the values since", async () => {
  const { result } = renderHook(() => useSharedPreferences(a));
  act(() => { readingShared(a)('{"wrap":true}'); });
  expect(result.current).toEqual({ wrap: true });
  const before = readingShared(b);
  act(() => { changeShared(a, "id-a", { wrap: false }); });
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
  act(() => { changeShared(a, "id-a", { text: "x".repeat(5000) }); });
  expect(changeShared(b, "id-b", { more: "é".repeat(2000) })).toBe(false);
  expect(Object.keys(result.current)).toEqual(["text"]);
  writes[0]?.done();
  await settle();
  vi.mocked(pagePreferences).mockRejectedValueOnce(new Error("disk full"));
  changeShared(a, "id-a", { text: null });
  await settle();
  expect(notify).toHaveBeenCalledWith(expect.objectContaining({ title: "Could not save plugin preferences" }));
  vi.mocked(pagePreferences).mockClear();
  act(() => { changeShared(a, undefined, { wrap: true }); });
  expect(result.current).toEqual({ wrap: true });
  expect(pagePreferences).not.toHaveBeenCalled();
});
