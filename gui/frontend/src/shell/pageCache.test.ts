import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPageCache } from "./pageCache";

function fixture() {
  const { store, register } = createPageCache({ capacity: 2, keepMs: 100, subscribeMs: 10 });
  const add = (tabId: string, hidden = true, paneId = "one") => register({ tabId, hidden, paneId });
  const ids = () => store.getState().map(p => p.tabId);
  return { add, ids };
}

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it("shares a limit across panes and never evicts a visible document", async () => {
  const { add, ids } = fixture();
  add("active", false);
  add("a");
  add("b");
  add("other", false, "two");
  add("c", true, "two");
  await Promise.resolve();
  expect(ids()).toEqual(["active", "b", "other", "c"]);
  vi.advanceTimersByTime(100);
  expect(ids()).toEqual(["active", "other"]);
});

it("promotes an incoming tab before trimming and restarts its lifetime on the next switch", async () => {
  const { add, ids } = fixture();
  const show = add("a");
  add("b");
  vi.advanceTimersByTime(50);
  add("c");
  show?.();
  const hide = add("a", false);
  await Promise.resolve();
  expect(ids()).toEqual(["b", "c", "a"]);
  hide?.();
  const close = add("a");
  await Promise.resolve();
  expect(ids()).toEqual(["c", "a"]);
  vi.advanceTimersByTime(51);
  expect(ids()).toEqual(["c", "a"]);
  close?.();
  expect(ids()).toEqual(["c"]);
  vi.advanceTimersByTime(49);
  expect(ids()).toEqual([]);
});

it("offers only the displaced hidden document, never one closed, promoted or expired", async () => {
  const { register } = createPageCache({ capacity: 2, keepMs: 100, subscribeMs: 10 });
  const retired: string[] = [];
  function add(tabId: string, hidden = true) {
    return register({ tabId, hidden, paneId: "one", onEvict: () => { retired.push(tabId); } });
  }
  const promote = add("a");
  add("b");
  add("c");
  promote?.();
  add("a", false);
  await Promise.resolve();
  expect(retired).toEqual([]);
  const close = add("d");
  await Promise.resolve();
  expect(retired).toEqual(["b"]);
  close?.();
  vi.advanceTimersByTime(100);
  expect(retired).toEqual(["b"]);
});
