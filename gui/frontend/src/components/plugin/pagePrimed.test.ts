import { describe, expect, it, vi } from "vitest";
import { pageClient } from "./pageCalls";
import { testPageChannel } from "./testPageChannel";

// What came with the mount (PluginPageBody: primePage) is the first answer of the watches of the
// same name and arguments that have none, until one of them has its own answer after it.

interface Cf {
  watch: (name: string, args: object, hear: (v: unknown) => void, options?: object) => () => void;
  read: (name: string, args: object) => Promise<unknown>;
  invoke: (name: string, args: object) => Promise<unknown>;
}

function open() {
  const channel = testPageChannel();
  const window = { postMessage: vi.fn() } as unknown as { cf: Cf };
  const document_ = Object.defineProperties(document.implementation.createHTMLDocument(), {
    currentScript: { value: document.createElement("script") }, fonts: { value: { ready: new Promise(() => undefined) } },
  });
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", pageClient) as (...globals: unknown[]) => void;
  run(window, channel.Channel, document_, () => {});
  channel.receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "dark", reads: ["pr.get"], commands: ["pr.close"], actions: [] });
  const watched = () => channel.post.mock.calls.map(([m]) => m as { type: string; watches?: { id: number; command: string }[] })
    .flatMap((m) => m.type === "cf:view:watchResources" ? m.watches ?? [] : []);
  return { cf: window.cf, channel, watched };
}

const settled = () => new Promise((done) => { setTimeout(done, 0); });
const whole = { ok: true, data: { pullRequest: { title: "One", body: "text" }, work: "s-1" } };

it("gives the first watch of the same name and arguments what came with the mount, then its own answer", async () => {
  const { cf, channel, watched } = open();
  channel.receive("primed", { name: "pr.get", args: { repo: "o/r", number: 7 }, result: whole });
  const heard = vi.fn();
  cf.watch("pr.get", { number: 7, repo: "o/r" }, heard, { select: ["pullRequest.title"] });
  await settled();
  expect(heard.mock.calls).toEqual([[whole]]);
  // The app was asked all the same: its answer is the watch's from now.
  const [watch] = watched();
  const own = { ok: true, data: { pullRequest: { title: "One" } } };
  channel.receive("resource", { values: [{ id: watch?.id, result: own }] });
  expect(heard.mock.calls.at(-1)).toEqual([own]);
  // Something newer than the mount's value is there now: a watch made after it has to ask.
  const later = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, later, { select: ["work"] });
  await settled();
  expect(later).not.toHaveBeenCalled();
});

it("gives it to the watches that wait for their own answer, and to no other value", async () => {
  const { cf, channel } = open();
  const waits = vi.fn(), also = vi.fn(), other = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, waits, { select: ["work"] });
  cf.watch("pr.get", { repo: "o/r", number: 7 }, also, { select: ["pullRequest.title"] });
  cf.watch("pr.get", { repo: "o/r", number: 8 }, other);
  await settled();
  channel.receive("primed", { name: "pr.get", args: { number: 7, repo: "o/r" }, result: whole });
  expect(waits.mock.calls).toEqual([[whole]]);
  expect(also.mock.calls).toEqual([[whole]]);
  expect(other).not.toHaveBeenCalled();
});

it("is taken by nobody once a watch of the same has its own answer, which may be newer", async () => {
  const { cf, channel, watched } = open();
  const waits = vi.fn(), answered = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, waits, { select: ["work"] });
  cf.watch("pr.get", { repo: "o/r", number: 7 }, answered, { select: ["pullRequest.title"] });
  await settled();
  const [, second] = watched();
  const own = { ok: true, data: { pullRequest: { title: "Two" } } };
  channel.receive("resource", { values: [{ id: second?.id, result: own }] });
  channel.receive("primed", { name: "pr.get", args: { number: 7, repo: "o/r" }, result: whole });
  expect(waits).not.toHaveBeenCalled();
  expect(answered.mock.calls).toEqual([[own]]);
  // Nor is it kept for a watch made after.
  const later = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, later);
  await settled();
  expect(later).not.toHaveBeenCalled();
});

describe("goes", () => {
  const args = { repo: "o/r", number: 7 };
  const lateWatch = async (cf: Cf) => {
    const later = vi.fn();
    cf.watch("pr.get", args, later, { select: ["work"] });
    await settled();
    return later;
  };

  it("when the page acts, and stays for its reads", async () => {
    const { cf, channel } = open();
    channel.receive("primed", { name: "pr.get", args, result: whole });
    void cf.read("pr.get", args);
    expect((await lateWatch(cf)).mock.calls).toEqual([[whole]]);
    channel.receive("primed", { name: "pr.get", args: { ...args, number: 8 }, result: whole });
    void cf.invoke("pr.close", args);
    const after = vi.fn();
    cf.watch("pr.get", { ...args, number: 8 }, after);
    await settled();
    expect(after).not.toHaveBeenCalled();
  });

  it("when the page is given another target", async () => {
    const { cf, channel } = open();
    channel.receive("primed", { name: "pr.get", args, result: whole });
    channel.receive("snapshot", { instance: "other", version: 1, theme: {}, scheme: "dark", reads: ["pr.get"], commands: [], actions: [] });
    await settled();
    await settled();
    expect(await lateWatch(cf)).not.toHaveBeenCalled();
  });

  it("a few seconds after it came", async () => {
    vi.useFakeTimers();
    try {
      const { cf, channel } = open();
      channel.receive("primed", { name: "pr.get", args, result: whole });
      vi.advanceTimersByTime(3000);
      const later = vi.fn();
      cf.watch("pr.get", args, later);
      await vi.runAllTimersAsync();
      expect(later).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });
});

it("takes nothing that is no value", async () => {
  const { cf, channel } = open();
  channel.receive("primed", { name: "pr.get", args: { repo: "o/r", number: 7 }, result: { ok: false, code: "not-found", error: "gone" } });
  const heard = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, heard);
  await settled();
  expect(heard).not.toHaveBeenCalled();
});
