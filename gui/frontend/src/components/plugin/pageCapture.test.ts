import { expect, it, vi } from "vitest";
import { testPageChannel } from "./testPageChannel";
import client from "./pageClient.js?raw";

it("waits for initial events, an empty source, a read and fonts before measuring a custom page", async () => {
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
    on: (source: string, listener: (event: unknown) => void) => void;
    read: (name: string) => Promise<unknown>;
  } };
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "innerHeight", "addEventListener", "requestAnimationFrame", client) as (...args: unknown[]) => void;
  const paints = () => send.mock.calls.filter(([message]) => (message as { type: string }).type === "cf:view:painted");
  vi.useFakeTimers();
  try {
    run(bridge, Channel, doc, 500, page.addEventListener.bind(page), (cb: FrameRequestCallback) => setTimeout(cb, 10));
    const seen = vi.fn();
    bridge.cfView.on("threads", seen);
    bridge.cfView.on("empty", seen);
    deliver("snapshot", { capture: true, version: 4, theme: {}, events: ["threads", "empty"], reads: ["thread.list"] });
    const rows = bridge.cfView.read("thread.list");
    deliver("events", { source: "threads", events: [1, 2] });
    expect(seen.mock.calls).toEqual([[{ source: "threads", event: 1, snapshot: true }], [{ source: "threads", event: 2, snapshot: true }]]);
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    ready();
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    deliver("events", { source: "empty", events: [] });
    await vi.advanceTimersByTimeAsync(60);
    expect(paints()).toHaveLength(0);
    deliver("response", { id: 1, result: { ok: true } });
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
