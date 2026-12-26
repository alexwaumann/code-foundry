import { expect, it, vi } from "vitest";
import { testPageChannel } from "./testPageChannel";
import { pageClient as client } from "./pageCalls";

it("waits for the first value of a watch, a read and fonts before measuring a custom page", async () => {
  // Give the shipped script a separate document and deterministic frames.
  const page = new EventTarget();
  const { Channel, post: send, receive: deliver } = testPageChannel();
  let ready: () => void = () => undefined;
  const fonts = new Promise<void>((resolve) => { ready = resolve; });
  let loading = true;
  const doc = {
    querySelector: (selector: string) => loading && selector === "[data-cf-loading]",
    readyState: "complete", fonts: { ready: fonts },
    documentElement: { style: {} }, scrollingElement: { scrollHeight: 740, scrollWidth: window.innerWidth + 86 },
  };
  const bridge = { postMessage: vi.fn() } as unknown as { cfView: {
    watch: (name: string, args: object, listener: (value: unknown) => void) => void;
    read: (name: string) => Promise<unknown>;
  } };
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "innerHeight", "addEventListener", "requestAnimationFrame", client) as (...args: unknown[]) => void;
  const paints = () => send.mock.calls.filter(([message]) => (message as { type: string }).type === "cf:view:painted");
  vi.useFakeTimers();
  try {
    run(bridge, Channel, doc, 500, page.addEventListener.bind(page), (cb: FrameRequestCallback) => setTimeout(cb, 10));
    const seen = vi.fn();
    bridge.cfView.watch("pr.list", {}, seen);
    deliver("snapshot", { capture: true, version: 4, theme: {}, reads: ["thread.list", "pr.list"] });
    const rows = bridge.cfView.read("thread.list");
    type Sent = { type: string; id?: number; watches?: { id: number }[] };
    const id = (type: string) => {
      const sent = send.mock.calls.find(([m]) => (m as Sent).type === "cf:view:" + type)?.[0] as Sent | undefined;
      return sent?.watches?.[0]?.id ?? sent?.id;
    };
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    ready();
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    deliver("resource", { id: id("watchResources"), result: { ok: true, data: 1 } });
    expect(seen).toHaveBeenCalledExactlyOnceWith({ ok: true, data: 1 });
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    deliver("response", { id: id("read"), result: { ok: true } });
    await rows;
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    loading = false;
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toEqual([[{ type: "cf:view:painted", version: 4, overflow: 240, overflowX: 86 }]]);
  } finally {
    vi.useRealTimers();
  }
});

it("says what it refuses itself to whoever checks the page, and to nobody else", async () => {
  const page = new EventTarget();
  const { Channel, post, receive } = testPageChannel();
  const bridge = { postMessage: vi.fn() } as unknown as { cfView: {
    watch: (name: string, args: object, listener: (value: unknown) => void) => void;
    read: (name: string) => Promise<unknown>;
    invoke: (name: string) => Promise<unknown>;
  } };
  const doc = { currentScript: { hasAttribute: (name: string) => name === "data-artifact" }, querySelector: () => null, readyState: "complete", fonts: { ready: Promise.resolve() }, documentElement: { style: {}, scrollHeight: 740 } };
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "innerHeight", "addEventListener", "requestAnimationFrame", client) as (...args: unknown[]) => void;
  run(bridge, Channel, doc, 500, page.addEventListener.bind(page), () => 0);
  const refused = () => post.mock.calls.map(([m]) => m as { type: string; call?: string }).filter((m) => m.type === "cf:view:refused").map((m) => m.call);
  const snapshot = { theme: {}, reads: ["thread.list"], commands: ["pr.merge"] };
  receive("snapshot", { ...snapshot, capture: true, version: 1 });
  await bridge.cfView.read("thraed.list");
  await bridge.cfView.invoke("thread.send");
  bridge.cfView.watch("thraed.list", {}, () => {});
  expect(refused()).toEqual(['cf.read("thraed.list")', "thread.send", 'cf.watch("thraed.list")']);
  receive("ping", { id: 7 });
  expect(post).toHaveBeenLastCalledWith({ type: "cf:view:pong", id: 7, height: 740 });
  receive("snapshot", { ...snapshot, version: 2 });
  await bridge.cfView.invoke("thread.send");
  expect(refused()).toHaveLength(3);
});
