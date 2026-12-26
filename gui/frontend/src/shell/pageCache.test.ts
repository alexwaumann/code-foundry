import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { artifactOwner, createPageCache } from "./pageCache";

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

it("keeps a page with what the user typed: no expiry, no room made, not under pressure, until saved", async () => {
  const { store, register, pressure } = createPageCache({ capacity: 1, keepMs: 100, subscribeMs: 10 });
  const ids = () => store.getState().map(p => p.tabId);
  const typed = { tabId: "typed", hidden: true, paneId: "one" };
  const unkept = register(typed, true);
  register({ tabId: "a", hidden: true, paneId: "one" });
  register({ tabId: "b", hidden: true, paneId: "one" });
  await Promise.resolve();
  expect(ids()).toEqual(["typed", "b"]);
  pressure();
  vi.advanceTimersByTime(100);
  expect(ids()).toEqual(["typed"]);
  // Saved: it is a warm page as any other again.
  unkept?.();
  register(typed);
  vi.advanceTimersByTime(100);
  expect(ids()).toEqual([]);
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

it("keeps admitted tabs across panes and promotes only a still-warm waiter", async () => {
  const cache = createPageCache({ capacity: 1, keepMs: 100, subscribeMs: 10 });
  cache.configure(1, new Set());
  const retired = vi.fn();
  const add = (tabId: string, paneId: string, owner: string, hidden = true) =>
    cache.register({ tabId, paneId, owner, hidden, onEvict: retired });
  const active = () => cache.store.getState().filter(p => p.active).map(p => p.tabId);
  const ids = () => cache.store.getState().map(p => p.tabId);
  add("visible", "p", "first", false);
  const drop = add("dashboard", "p", "first");
  add("overflow", "q", "other");
  add("waiting", "r", "third");
  await Promise.resolve();
  expect(active()).toEqual(["dashboard"]);
  expect(ids()).toEqual(["visible", "dashboard", "waiting"]);
  expect(retired).toHaveBeenCalledOnce();
  vi.advanceTimersByTime(98);
  drop?.();
  expect(active()).toEqual(["waiting"]);
  vi.advanceTimersByTime(500);
  expect(active()).toEqual(["waiting"]);
  cache.configure(1, new Set(["third"]));
  expect(active()).toEqual([]);
  add("another", "p", "first");
  cache.configure(1, new Set());
  expect(active()).toEqual(["another"]);
  cache.configure(2, new Set());
  expect(active()).toEqual(["waiting", "another"]);
  cache.configure(0, new Set());
  expect(active()).toEqual([]);
  cache.pressure();
  await Promise.resolve();
  expect(ids()).toEqual(["visible"]);
  expect(retired).toHaveBeenCalledOnce();
});

it("admits artifacts and plugins from one queue and yields slots across spaces", () => {
  const cache = createPageCache({ capacity: 3, keepMs: 100, subscribeMs: 10 });
  const active = () => cache.store.getState().filter(s => s.active).map(s => s.tabId);
  cache.configure(1, new Set());
  const revoke = cache.register({ tabId: "board", paneId: "a", hidden: true, owner: artifactOwner });
  cache.register({ tabId: "monitor", paneId: "b", hidden: true, owner: "plugin" });
  cache.register({ tabId: "report", paneId: "c", hidden: true, owner: artifactOwner });
  expect(active()).toEqual(["board"]);
  revoke?.();
  expect(active()).toEqual(["monitor"]);
  cache.configure(1, new Set(["plugin"]));
  expect(active()).toEqual(["report"]);
  cache.configure(1, new Set());
  expect(active()).toEqual(["report"]);
  cache.pressure();
  expect(cache.store.getState()).toEqual([]);
});

it("bounds sustained activity even for a malformed limit and expires excess pages", async () => {
  const cache = createPageCache({ capacity: 3, keepMs: 100, subscribeMs: 10 });
  cache.configure(99, new Set());
  for (let i = 0; i < 10; i++) cache.register({ tabId: String(i), paneId: "p", owner: "monitor", hidden: true });
  await Promise.resolve();
  expect(cache.store.getState()).toHaveLength(8);
  vi.advanceTimersByTime(100);
  expect(cache.store.getState()).toHaveLength(5);
  cache.configure(NaN, new Set());
  vi.advanceTimersByTime(100);
  expect(cache.store.getState()).toHaveLength(0);
});

describe("pages whose documents can have each other's target", () => {
  function fixture() {
    const { store, register, configure } = createPageCache({ capacity: 3, keepMs: 100, subscribeMs: 10 });
    const evicted: string[] = [];
    const add = (tabId: string, hidden = true, group?: string, owner?: string) => register({ tabId, hidden, group, owner, paneId: group ?? "one", onEvict: () => { evicted.push(tabId); } });
    return { add, configure, evicted, ids: () => store.getState().map((p) => p.tabId) };
  }

  it("keeps the last one only, beside the others that there is room for", async () => {
    const { add, evicted, ids } = fixture();
    add("chart");
    add("a", true, "files");
    add("b", false, "files");
    add("z", true, "other files");
    await Promise.resolve();
    expect(evicted).toEqual([]);
    // On to the third file, whose tab has no page yet, then to the fourth.
    add("b", true, "files");
    await Promise.resolve();
    expect(evicted).toEqual(["a"]);
    expect(ids()).toEqual(["chart", "b", "z", "b"]);
  });

  it("lets one wait for the next file as long as a page of its group is in view", async () => {
    const { add, ids } = fixture();
    add("a", true, "files");
    const leave = add("b", false, "files");
    add("z", true, "other files");
    vi.advanceTimersByTime(1000);
    expect(ids()).toEqual(["a", "b"]);
    leave?.();
    vi.advanceTimersByTime(99);
    expect(ids()).toEqual(["a"]);
    vi.advanceTimersByTime(1);
    expect(ids()).toEqual([]);
    await Promise.resolve();
  });

  it("never takes one that was let in to work in the background", async () => {
    const { add, configure, evicted, ids } = fixture();
    configure(1, new Set());
    add("a", true, "files", "reader");
    add("b", true, "files", "reader");
    add("c", true, "files", "reader");
    await Promise.resolve();
    expect(ids()).toEqual(["a", "c"]);
    expect(evicted).toEqual(["b"]);
  });
});
