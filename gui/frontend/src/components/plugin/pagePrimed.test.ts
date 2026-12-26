import { expect, it, vi } from "vitest";
import { pageClient } from "./pageCalls";
import { testPageChannel } from "./testPageChannel";

// What came with the mount (PluginPageBody: primePage) is the first answer of the watches of the
// same name and arguments that have none, until one of them has its own answer after it.

interface Cf { watch: (name: string, args: object, hear: (v: unknown) => void, options?: object) => () => void }

function open() {
  const channel = testPageChannel();
  const window = { postMessage: vi.fn() } as unknown as { cf: Cf };
  const document_ = Object.defineProperties(document.implementation.createHTMLDocument(), {
    currentScript: { value: document.createElement("script") }, fonts: { value: { ready: new Promise(() => undefined) } },
  });
  // oxlint-disable-next-line typescript/no-implied-eval
  const run = new Function("window", "MessageChannel", "document", "addEventListener", pageClient) as (...globals: unknown[]) => void;
  run(window, channel.Channel, document_, () => {});
  channel.receive("snapshot", { instance: "demo", version: 1, theme: {}, scheme: "dark", reads: ["pr.get"], commands: [], actions: [] });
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

it("gives it to a watch that waits for its own answer, and to no watch that has one", async () => {
  const { cf, channel, watched } = open();
  const waits = vi.fn(), answered = vi.fn(), other = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, waits, { select: ["work"] });
  cf.watch("pr.get", { repo: "o/r", number: 7 }, answered, { select: ["pullRequest.title"] });
  cf.watch("pr.get", { repo: "o/r", number: 8 }, other);
  await settled();
  const [, second] = watched();
  const own = { ok: true, data: { pullRequest: { title: "One" } } };
  channel.receive("resource", { values: [{ id: second?.id, result: own }] });
  channel.receive("primed", { name: "pr.get", args: { number: 7, repo: "o/r" }, result: whole });
  expect(waits.mock.calls).toEqual([[whole]]);
  expect(answered.mock.calls).toEqual([[own]]);
  expect(other).not.toHaveBeenCalled();
});

it("takes nothing that is no value", async () => {
  const { cf, channel } = open();
  channel.receive("primed", { name: "pr.get", args: { repo: "o/r", number: 7 }, result: { ok: false, code: "not-found", error: "gone" } });
  const heard = vi.fn();
  cf.watch("pr.get", { repo: "o/r", number: 7 }, heard);
  await settled();
  expect(heard).not.toHaveBeenCalled();
});
