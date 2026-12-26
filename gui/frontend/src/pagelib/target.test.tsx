import { act, cleanup, render, renderHook, screen } from "@testing-library/react";
import { useEffect } from "react";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { loadSDK } from "./testSDK";
import type { DiffLocation, ViewClient } from "./view";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = {
  instance: "reader/file/file:1:/w/a.ts", version: 1, model: { path: "/w/a.ts" }, location: null, state: null, draft: null,
  reads: ["pr.get", "pr.list"], commands: ["pr.comment"], actions: ["click"], requests: [], theme: {},
};
const next = { ...snap, instance: "reader/file/file:1:/w/b.ts", model: { path: "/w/b.ts" } };

/** What a promise came to, once it has settled. */
const settled = async (p: Promise<unknown>) => {
  let value: unknown = "pending";
  void p.then((v) => { value = v; });
  await act(async () => { await Promise.resolve(); });
  return value;
};
/** Until the page has another target: the calls that it ends take some tasks. */
const changed = (view: ViewClient, { instance }: { instance: string }) => act(() => vi.waitFor(() => { expect(view.getSnapshot()?.instance).toBe(instance); }));

describe("a page's location", () => {
  it("brings the same line again as news, and nothing for the same opening", async () => {
    const { view, useView, deliver } = await loadSDK();
    const heard = vi.fn();
    view.subscribe(heard);
    const live = renderHook(() => useView()?.location);
    deliver("snapshot", snap);
    expect(live.result.current).toBeNull();
    deliver("snapshot", { ...snap, location: { line: 4, seq: 10 } });
    const first = live.result.current;
    expect(first).toEqual({ line: 4, seq: 10 });
    deliver("snapshot", { ...snap, location: { seq: 10, line: 4 } });
    expect(live.result.current).toBe(first);
    expect(heard).toHaveBeenCalledTimes(2);
    deliver("snapshot", { ...snap, location: { line: 4, seq: 11 } });
    expect(live.result.current).toEqual({ line: 4, seq: 11 });
    // A new model keeps the place's identity, so an effect on it does not run again.
    const kept = live.result.current;
    deliver("snapshot", { ...snap, version: 2, location: { line: 4, seq: 11 } });
    expect(live.result.current).toBe(kept);
  });

  it("is the same object for a comparison until something of it changes, in whatever order it comes", async () => {
    const { useView, deliver } = await loadSDK();
    const live = renderHook(() => useView<object, DiffLocation>()?.location);
    deliver("snapshot", { ...snap, location: { base: { kind: "ref", ref: "main" }, head: { kind: "index" }, paths: ["a", "b"], seq: 1 } });
    const first = live.result.current;
    deliver("snapshot", { ...snap, version: 2, location: { seq: 1, paths: ["a", "b"], head: { kind: "index" }, base: { ref: "main", kind: "ref" } } });
    expect(live.result.current).toBe(first);
    deliver("snapshot", { ...snap, version: 2, location: { ...first, paths: ["b", "a"] } });
    expect(live.result.current).toEqual({ ...first, paths: ["b", "a"] });
    deliver("snapshot", { ...snap, version: 2, location: { ...first, path: "b" } });
    expect(live.result.current).toEqual({ ...first, path: "b" });
    deliver("snapshot", { ...snap, version: 2, location: { ...first, base: { kind: "ref", ref: "dev" } } });
    expect(live.result.current?.base).toEqual({ kind: "ref", ref: "dev" });
  });

  it("is asked for with setLocation, and changes when the shell says so", async () => {
    const { view, deliver, named } = await loadSDK();
    // There is no tab to set it in yet.
    view.setLocation?.({ path: "a.ts" });
    const location = { base: { kind: "merge-base" }, head: { kind: "working-tree" }, seq: 0 };
    deliver("snapshot", { ...snap, location });
    const before = named.length;
    expect(before).toBe(named.filter((m) => m.type !== "cf:view:location").length);
    view.setLocation?.({ path: "a.ts", head: null, base: undefined });
    expect(named.slice(before)).toEqual([{ type: "cf:view:location", change: { path: "a.ts", head: null }, instance: snap.instance }]);
    expect(view.getSnapshot()?.location).toEqual(location);
    for (const wrong of [undefined, null, "a.ts", ["a.ts"], () => {}]) expect(() => view.setLocation?.(wrong as never)).toThrow(TypeError);
    expect(named).toHaveLength(before + 1);
  });

  it("is set for the target that the page names, as long as it has shown it", async () => {
    const { view, deliver, named } = await loadSDK();
    deliver("snapshot", snap);
    deliver("snapshot", next);
    await changed(view, next);
    const before = named.length;
    view.setLocation?.({ path: "late.ts" }, snap.instance);
    view.setLocation?.({ path: "now.ts" });
    view.setLocation?.({ path: "never.ts" }, "reader/file/file:1:/w/c.ts");
    expect(named.slice(before)).toMatchObject([{ change: { path: "late.ts" }, instance: snap.instance }, { change: { path: "now.ts" }, instance: next.instance }]);
  });

  it("is not there on a surface without places", async () => {
    const { view, deliver } = await loadSDK();
    deliver("snapshot", { ...snap, location: undefined });
    expect(view.getSnapshot()).not.toHaveProperty("location");
  });
});

describe("values a surface's pages share", () => {
  it("shows a write at once, and skips what the shell sent before it took the write", async () => {
    const { view, useSharedPreference, deliver, sent } = await loadSDK();
    deliver("shared", { values: { wrap: true, split: "side" }, seq: 0 });
    deliver("snapshot", snap);
    const wrap = renderHook(() => useSharedPreference("wrap", false));
    expect(wrap.result.current[0]).toBe(true);
    act(() => { wrap.result.current[1]((on) => !on); });
    expect(wrap.result.current[0]).toBe(false);
    expect(sent("shared")).toEqual([{ type: "cf:view:shared", patch: { wrap: false }, seq: 1, id: expect.any(Number) as number }]);
    // Another page's change, sent before the shell read this one's.
    deliver("shared", { values: { wrap: true, split: "one" }, seq: 0 });
    expect(view.getSnapshot()?.shared).toEqual({ wrap: false, split: "side" });
    deliver("shared", { values: { wrap: false, split: "one" }, seq: 1 });
    expect(view.getSnapshot()?.shared).toEqual({ wrap: false, split: "one" });
  });

  it("tells a page without React of another page's change, and removes a member set to null", async () => {
    const { view, deliver } = await loadSDK();
    deliver("snapshot", snap);
    const heard = vi.fn();
    view.subscribe(heard);
    heard.mockClear();
    void view.rememberShared?.({ a: 1, b: { deep: [true] }, c: undefined });
    expect(heard).not.toHaveBeenCalled();
    void view.rememberShared?.({ a: null });
    expect(view.getSnapshot()?.shared).toEqual({ b: { deep: [true] } });
    deliver("shared", { values: { b: 2 }, seq: 2 });
    expect(heard).toHaveBeenCalledTimes(1);
    expect(heard.mock.calls[0]?.[0]).toMatchObject({ shared: { b: 2 }, model: snap.model });
    // Kept apart from what the page keeps for its target.
    void view.remember({ line: 3 });
    expect(view.getSnapshot()).toMatchObject({ state: { line: 3 }, shared: { b: 2 } });
  });

  it("refuses what the shell would not keep, and still hears of other pages' changes", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    const tooLarge = { ok: false, code: "too-large", error: "rememberShared: what is kept takes at most 8 KiB of JSON together, so nothing was changed" };
    for (const wrong of [[1], "wrap", undefined, 4n]) expect(await view.rememberShared?.(wrong as never)).toMatchObject({ ok: false, code: "invalid" });
    // Bytes of JSON, in which "<" is one and "é" two. A member takes its name and punctuation too.
    const kept = view.rememberShared?.({ a: "<".repeat(8192 - 8) });
    expect(await view.rememberShared?.({ a: "<".repeat(8192 - 7) })).toEqual(tooLarge);
    expect(await view.rememberShared?.({ a: "é".repeat(4096) })).toEqual(tooLarge);
    expect(await view.rememberShared?.({ b: 1 })).toEqual(tooLarge);
    // A change that removes more than it may carry does not fit the message.
    expect(await view.rememberShared?.({ a: null, ["x".repeat(8192)]: null })).toEqual(tooLarge);
    expect(sent("shared")).toHaveLength(1);
    // The user hears of each as well.
    expect(sent("oversize")).toEqual(Array(4).fill(expect.objectContaining({ kib: 8, call: "rememberShared", error: tooLarge.error.replace("rememberShared: ", "") })));
    deliver("response", { id: sent("shared")[0]?.id, result: { ok: true, data: null } });
    expect(await kept).toEqual({ ok: true, data: null });
    deliver("shared", { values: { a: 1 }, seq: 1 });
    expect(view.getSnapshot()?.shared).toEqual({ a: 1 });
  });
});

describe("what a page keeps for its target", () => {
  const own = { ...snap, state: { fold: [1], wrap: true }, draft: { text: "Hi" } };

  it("changes the members that a call names, takes those away that are null, and all with null", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", own);
    void view.remember({ line: 3, fold: null, none: undefined });
    void view.rememberDraft({ at: { deep: null } });
    expect(view.getSnapshot()).toMatchObject({ state: { wrap: true, line: 3 }, draft: { text: "Hi", at: { deep: null } } });
    expect(sent("remember")[0]?.state).toEqual({ wrap: true, line: 3 });
    void view.remember(null);
    void view.rememberDraft(null);
    expect(view.getSnapshot()).toMatchObject({ state: null, draft: null });
    expect(sent("draft").at(-1)?.state).toBeNull();
  });

  it("loads a value of an earlier version that is no object, and an object takes its place", async () => {
    const { view, deliver } = await loadSDK();
    deliver("snapshot", { ...snap, state: [1, 2], draft: "half a comment" });
    expect(view.getSnapshot()).toMatchObject({ state: [1, 2], draft: "half a comment" });
    void view.remember({ rows: 2 });
    void view.rememberDraft({ text: "half a comment" });
    expect(view.getSnapshot()).toMatchObject({ state: { rows: 2 }, draft: { text: "half a comment" } });
  });

  it("answers a value that is over the limit or that is none, and keeps what there was", async () => {
    const { view, deliver, sent } = await loadSDK();
    expect(await view.remember({ a: 1 })).toMatchObject({ ok: false, code: "unavailable" });
    deliver("snapshot", own);
    for (const wrong of ["text", [1], 4, undefined, { n: 4n }]) expect(await view.remember(wrong as never)).toMatchObject({ ok: false, code: "invalid" });
    expect(await view.remember({ a: 1 }, 5 as never)).toMatchObject({ ok: false, code: "invalid" });
    expect(await view.remember({ text: "x".repeat(8192) })).toEqual({ ok: false, code: "too-large", error: "remember: what is kept takes at most 8 KiB of JSON together, so nothing was changed" });
    expect(await view.rememberDraft({ text: "x".repeat(800 * 1024) })).toMatchObject({ ok: false, code: "too-large" });
    expect(view.getSnapshot()).toMatchObject({ state: own.state, draft: own.draft });
    expect(sent("remember").concat(sent("draft"))).toEqual([]);
    expect(sent("oversize").map((m) => m.kib)).toEqual([8, 800]);
  });

  it("answers with what became of the write in the app, also when that says nothing", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", own);
    const refused = view.remember({ line: 3 });
    deliver("response", { id: sent("remember")[0]?.id, result: { ok: false, code: "unavailable", error: "The disk is full." } });
    expect(await refused).toEqual({ ok: false, code: "unavailable", error: "The disk is full." });
    // The page goes on with its value, which the next write brings again.
    expect(view.getSnapshot()).toMatchObject({ state: { line: 3 } });
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const silent = view.remember({ line: 4 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await silent).toMatchObject({ ok: false, code: "timeout" });
  });

  it("has null for a value of a hook, and no member of it for the initial one", async () => {
    const { view, usePreference, useDraft, useSharedPreference, deliver } = await loadSDK();
    deliver("snapshot", snap);
    const live = renderHook(() => ({ open: usePreference<string | null>("open", "first"), reply: useDraft<number | null>("reply", 1), wrap: useSharedPreference<boolean | null>("wrap", true) }));
    act(() => { live.result.current.open[1](null); live.result.current.reply[1](null); live.result.current.wrap[1](false); });
    expect([live.result.current.open[0], live.result.current.reply[0], live.result.current.wrap[0]]).toEqual([null, null, false]);
    expect(view.getSnapshot()).toMatchObject({ state: { open: null }, draft: { reply: null } });
    // Another member's change leaves it.
    act(() => { void view.remember({ line: 1 }); });
    expect(live.result.current.open[0]).toBeNull();
    act(() => { void view.remember({ open: null }); live.result.current.wrap[1](null); });
    expect([live.result.current.open[0], live.result.current.wrap[0]]).toEqual(["first", true]);
  });
});

describe("another target for a page that is up", () => {
  it("ends every call of the old one as cancelled, and lets no late answer through", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    const calls = [
      ...Array.from({ length: 9 }, () => view.read("pr.list")),
      view.invoke("pr.comment", { repo: "o/r", number: 1, body: "Hi" }),
      view.fetch("https://api.test/"),
      ...Array.from({ length: 8 }, () => view.fetch("https://api.test/waiting")),
    ];
    const acted = view.act("click");
    const old = [...sent("read"), ...sent("invoke"), ...sent("fetch")].map((m) => m.id as number);
    const reads = sent("read").length;
    const fetches = sent("fetch").length;
    deliver("snapshot", next);
    for (const call of calls) expect(await settled(call)).toMatchObject({ ok: false, code: "cancelled" });
    expect(await settled(acted)).toMatchObject({ ok: false, code: "cancelled" });
    await changed(view, next);
    // Nothing that waited for a place is sent for the new target.
    expect(sent("read")).toHaveLength(reads);
    expect(sent("invoke")).toHaveLength(1);
    expect(sent("fetch")).toHaveLength(fetches);
    for (const id of old) deliver("response", { id, result: { ok: true, data: "late" } });
    // Places are free again.
    const read = view.read("pr.list");
    const id = sent("read").at(-1)?.id;
    deliver("response", { id, result: { ok: true, data: "new" } });
    expect(await settled(read)).toMatchObject({ ok: true, data: "new" });
  });

  it("tells the page of a cancelled call while it still has the old target, and only then of the new one", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", { ...snap, reads: ["pr.list"] });
    const heard: string[] = [];
    const at = () => view.getSnapshot<{ path: string }>()?.model.path ?? "";
    const end = (r: { ok: true } | { ok: false; code: string }) => (r.ok ? "ok" : r.code);
    const retry = () => view.read("pr.list").then((r) => { heard.push(`again ${end(r)} at ${at()}`); });
    void view.read("pr.list").then((r) => {
      heard.push(`read ${end(r)} at ${at()}`);
      // Nothing of this reaches the shell: it is of a target that the page is leaving.
      void view.act("click").then((r) => { heard.push(`clicked again ${end(r)} at ${at()}`); });
      view.watch("pr.list", {}, (result) => { heard.push(`watch ${end(result)}`); });
      return retry();
    });
    void view.act("click").then((r) => { heard.push(`act ${end(r)} at ${at()}`); });
    view.subscribe((s) => { heard.push("target " + (s.model as { path: string }).path); });
    heard.length = 0;
    const before = [sent("read").length, sent("act").length];
    deliver("snapshot", next);
    // What the shell says next waits for its turn.
    deliver("snapshot", { ...next, version: 2, location: { line: 5, seq: 1 } });
    expect(heard).toEqual([]);
    await changed(view, next);
    expect(heard).toEqual([
      "read cancelled at /w/a.ts", "act cancelled at /w/a.ts",
      "clicked again cancelled at /w/a.ts", "again cancelled at /w/a.ts",
      "target /w/b.ts", "target /w/b.ts",
    ]);
    expect(view.getSnapshot()).toMatchObject({ version: 2, location: { line: 5 } });
    expect([sent("read").length, sent("act").length]).toEqual(before);
    // The watch is of the page, so it runs for the new target.
    expect(sent("watch")).toHaveLength(1);
    deliver("resource", { id: sent("watch")[0]?.id, result: { ok: true, data: 1 } });
    expect(heard.at(-1)).toBe("watch ok");
  });

  it("is not held up by a page that calls again and again", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    let turns = 0;
    const again = (): Promise<void> => view.read("pr.list").then((r) => { if (!r.ok && ++turns < 1000) return again(); });
    void again();
    deliver("snapshot", next);
    await changed(view, next);
    expect(turns).toBeLessThan(20);
    // The page is on the new target now, so its next read is of that one.
    await vi.waitFor(() => { expect(sent("read")).toHaveLength(2); });
  });

  it("names its target in every message", async () => {
    const { view, deliver, named } = await loadSDK();
    const calls = () => {
      void view.read("pr.list");
      void view.invoke("pr.comment", { repo: "o/r", number: 1, body: "Hi" });
      void view.fetch("https://api.test/");
      void view.act("click");
      view.watch("pr.list", {}, () => {});
      void view.remember({ fold: 1 });
      void view.rememberDraft({ text: "draft" });
    };
    deliver("snapshot", snap);
    calls();
    const first = named.length;
    expect(new Set(named.map((m) => m.instance))).toEqual(new Set([snap.instance]));
    deliver("snapshot", next);
    await changed(view, next);
    calls();
    expect(new Set(named.slice(first).map((m) => m.instance))).toEqual(new Set([next.instance]));
    expect(new Set(named.slice(first).map((m) => m.type))).toEqual(new Set(named.slice(0, first).map((m) => m.type)));
  });

  it("gives the new target's own state, draft and place, and keeps what the surface shares", async () => {
    const { view, deliver } = await loadSDK();
    deliver("shared", { values: { wrap: true }, seq: 0 });
    deliver("snapshot", { ...snap, location: { line: 9, seq: 5 }, state: { followed: 5 } });
    void view.remember({ followed: 5, fold: [1] });
    void view.rememberDraft({ text: "half a comment" });
    const heard: unknown[] = [];
    view.subscribe((s) => { heard.push([s.instance, s.model, s.location, s.state, s.draft, s.shared]); });
    heard.length = 0;
    // The same place and the same version say nothing here: it is another target.
    deliver("snapshot", { ...next, location: { line: 9, seq: 5 }, state: null, draft: { text: "other" } });
    expect(heard).toEqual([[next.instance, next.model, { line: 9, seq: 5 }, null, { text: "other" }, { wrap: true }]]);
  });

  it("keeps a value for the target that the page names, as long as it has shown it", async () => {
    const { view, deliver, named } = await loadSDK();
    deliver("snapshot", snap);
    deliver("snapshot", { ...next, state: { of: "b" } });
    const before = named.length;
    const kept = view.remember({ fold: "a" }, snap.instance);
    void view.rememberDraft({ text: "of a" }, snap.instance);
    expect(await view.remember({ fold: "c" }, "reader/file/file:1:/w/c.ts")).toMatchObject({ ok: false, code: "invalid" });
    const id = expect.any(Number) as number;
    expect(named.slice(before)).toEqual([
      { type: "cf:view:remember", state: { fold: "a" }, instance: snap.instance, write: 1, id },
      { type: "cf:view:draft", state: { text: "of a" }, instance: snap.instance, write: 2, id },
    ]);
    // The answer comes for the target that the page has left.
    deliver("response", { id: named[before]?.id, result: { ok: true, data: null } });
    expect(await kept).toEqual({ ok: true, data: null });
    expect(view.getSnapshot()).toMatchObject({ state: { of: "b" }, draft: null });
    // What the shell has for it again can be older than what the page has saved since.
    deliver("snapshot", { ...snap, state: { fold: "old" }, writes: 1 });
    expect(view.getSnapshot()).toMatchObject({ state: { fold: "a" }, draft: { text: "of a" } });
  });

  it("takes what another document saved for a target since this one had it", async () => {
    const { view, deliver, named } = await loadSDK();
    deliver("snapshot", snap);
    void view.remember({ fold: "a" });
    void view.rememberDraft({ text: "half" });
    deliver("snapshot", next);
    const other = { state: { fold: "of the other" }, draft: { text: "whole" }, writes: 2 };
    deliver("snapshot", { ...snap, ...other });
    expect(view.getSnapshot()).toMatchObject({ state: other.state, draft: other.draft });
    // Not while the target stays: what the page saves meanwhile is always newer.
    deliver("snapshot", { ...snap, version: 2, state: { fold: "a" }, draft: { text: "half" }, writes: 2 });
    expect(view.getSnapshot()).toMatchObject({ version: 2, state: other.state, draft: other.draft });
    void view.remember({ fold: "b" });
    expect(named.at(-1)).toMatchObject({ write: 3 });
  });

  it("says when it has come to a target that the shell covers, and when that is drawn", async () => {
    const { deliver, named, view } = await loadSDK();
    const said = () => named.filter((m) => m.type === "cf:view:entered" || m.type === "cf:view:drawn");
    deliver("snapshot", snap);
    expect(said()).toEqual([]);
    let painted = false;
    view.subscribe((s) => { if (s.instance === next.instance) requestAnimationFrame(() => { painted = true; }); });
    deliver("snapshot", { ...next, covered: true });
    const entered = { type: "cf:view:entered", instance: next.instance };
    expect(said()).toEqual([entered]);
    await act(() => vi.waitFor(() => { expect(said()).toEqual([entered, { type: "cf:view:drawn", instance: next.instance }]); }));
    expect(painted).toBe(true);
    deliver("snapshot", { ...next, version: 2 });
    expect(said()).toHaveLength(2);
  });

  it("asks again for the watches that the page kept, and hears nothing of the old ones", async () => {
    const { view, deliver, sent } = await loadSDK();
    deliver("snapshot", snap);
    const [kept, dropped] = [vi.fn(), vi.fn()];
    view.watch("pr.list", {}, kept);
    const drop = view.watch("pr.get", { repo: "o/r", number: 1 }, dropped);
    await Promise.resolve();
    const [first, second] = sent("watch").map((m) => m.id as number);
    view.subscribe((s) => { if (s.instance === next.instance) drop(); });
    deliver("snapshot", next);
    await act(async () => { await Promise.resolve(); });
    expect(sent("watch").slice(2)).toEqual([expect.objectContaining({ command: "pr.list" })]);
    deliver("resource", { id: first, result: { ok: true, data: "old" } });
    deliver("resource", { id: second, result: { ok: true, data: "old" } });
    expect(kept).not.toHaveBeenCalled();
    expect(dropped).not.toHaveBeenCalled();
    deliver("resource", { id: sent("watch").at(-1)?.id, result: { ok: true, data: "new" } });
    expect(kept).toHaveBeenCalledExactlyOnceWith({ ok: true, data: "new" });
  });

  it("asks for a watch that it began before another target came under the number it has there", async () => {
    const { view, deliver, sent, counts } = await loadSDK();
    deliver("snapshot", snap);
    view.watch("pr.list", {}, () => {});
    deliver("snapshot", next);
    await act(async () => { await Promise.resolve(); });
    // Asked for once, as the new target's, and never ended under the old number.
    expect(sent("watch")).toEqual([expect.objectContaining({ id: 2, command: "pr.list" })]);
    expect(counts("unwatchResource")).toBe(0);
  });

  it("reaches everyone, and starts the watches again, after a listener that throws", async () => {
    const { view, useView, deliver, sent } = await loadSDK();
    const reported = vi.fn();
    vi.stubGlobal("reportError", reported);
    deliver("snapshot", snap);
    const [kept, heard] = [vi.fn(), vi.fn()];
    view.watch("pr.list", {}, kept);
    await Promise.resolve();
    const broken = new Error("no such element");
    view.subscribe((s) => { if (s.instance === next.instance) throw broken; });
    view.subscribe(heard);
    const drawn = renderHook(() => useView()?.instance);
    heard.mockClear();
    deliver("snapshot", next);
    await act(async () => { await Promise.resolve(); });
    expect(reported).toHaveBeenCalledExactlyOnceWith(broken);
    expect(heard).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ instance: next.instance }));
    expect(drawn.result.current).toBe(next.instance);
    expect(sent("watch")).toHaveLength(2);
    vi.unstubAllGlobals();
  });

  it("has failed on a target for which a script throws before it is drawn, whatever it drew before", async () => {
    const { view, deliver, sent, page } = await loadSDK();
    // What the window does with an error that nothing caught.
    const throws = (message: string) => page.dispatchEvent(new ErrorEvent("error", { message }));
    const isDrawn = (times: number) => act(() => vi.waitFor(() => { expect(sent("drawn")).toHaveLength(times); }));
    // jsdom has none. The page always shows something.
    Object.defineProperty(document.body, "innerText", { configurable: true, value: "a.ts" });
    onTestFinished(() => { Reflect.deleteProperty(document.body, "innerText"); });
    deliver("snapshot", snap);
    deliver("snapshot", { ...next, covered: true });
    await isDrawn(1);
    // This one leaves the page up.
    throws("a click");
    await vi.waitFor(() => { expect(sent("error")).toHaveLength(1); });
    expect(sent("failed")).toEqual([]);
    view.subscribe((s) => { if (s.instance === snap.instance) throws("no such row"); });
    deliver("snapshot", { ...snap, covered: true });
    expect(sent("failed")).toEqual([expect.objectContaining({ kind: "error", message: "no such row" })]);
    await isDrawn(2);
    expect(sent("error")).toHaveLength(1);
  });

  it("needs only a key in React: the old view saves for its own target as it leaves", async () => {
    const { view, useView, useResource, usePreference, useDraft, deliver, sent, named } = await loadSDK();
    function File({ path }: { path: string }) {
      const { data } = useResource("pr.get", { repo: path, number: 1 });
      const [fold, setFold] = usePreference("fold", "none");
      const [note, setNote] = useDraft("note", "");
      useEffect(() => { if (fold === "none") setFold(path); }, [fold, path, setFold]);
      // What a view saves as it goes, or a timer of it that had not run yet.
      useEffect(() => () => {
        setFold((was) => was + " left");
        setNote("note of " + path);
      }, [path, setFold, setNote]);
      return <p>{path} {JSON.stringify(data)} {fold} {note}</p>;
    }
    function Page() {
      const snapshot = useView<{ path: string }>();
      return snapshot && <File key={snapshot.instance} path={snapshot.model.path} />;
    }
    render(<Page />);
    deliver("snapshot", { ...snap, state: { size: 2 } });
    deliver("resource", { id: sent("watch")[0]?.id, result: { ok: true, data: "A" } });
    expect(screen.getByText('/w/a.ts "A" /w/a.ts')).toBeTruthy();
    const before = named.length;
    deliver("snapshot", next);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("/w/b.ts /w/b.ts")).toBeTruthy();
    expect(sent("watch").map((m) => (m.args as { repo: string }).repo)).toEqual(["/w/a.ts", "/w/b.ts"]);
    expect(view.getSnapshot()).toMatchObject({ state: { fold: "/w/b.ts" }, draft: null });
    const saved = named.slice(before).filter((m) => m.type === "cf:view:remember" || m.type === "cf:view:draft");
    expect(saved).toEqual([
      // With the other values of A, which this view knows nothing of.
      { type: "cf:view:remember", instance: snap.instance, state: { size: 2, fold: "/w/a.ts left" }, write: 2 },
      { type: "cf:view:draft", instance: snap.instance, state: { note: "note of /w/a.ts" }, write: 3 },
      { type: "cf:view:remember", instance: next.instance, state: { fold: "/w/b.ts" }, write: 1 },
    ]);
    deliver("snapshot", snap);
    await act(async () => { await Promise.resolve(); });
    expect(screen.getByText("/w/a.ts /w/a.ts left note of /w/a.ts")).toBeTruthy();
  });

  it("is a new target each time, back to the first one too", async () => {
    const { view, deliver } = await loadSDK();
    deliver("snapshot", snap);
    const seen: string[] = [];
    view.subscribe((s) => { seen.push(s.instance); });
    seen.length = 0;
    deliver("snapshot", next);
    const read = view.read("pr.list");
    deliver("snapshot", snap);
    expect(await settled(read)).toMatchObject({ code: "cancelled" });
    await changed(view, snap);
    expect(seen).toEqual([next.instance, snap.instance]);
  });
});

/**
 * The document's scrolling as WebKit does it: `scrollTo` moves at once, and the event comes with
 * the next frame, one for all the moves since the last. Then the sizes are observed.
 * e2e/page-target.spec.ts runs the same in WebKit.
 */
function scrolling(page: EventTarget) {
  let height = 5000;
  let moved = false;
  const observers = new Set<() => void>();
  vi.stubGlobal("scrollX", 0);
  vi.stubGlobal("scrollY", 0);
  const to = (y: number) => {
    const top = Math.max(0, Math.min(y, height - 500));
    moved ||= top !== window.scrollY;
    vi.stubGlobal("scrollY", top);
  };
  vi.spyOn(window, "scrollTo").mockImplementation(((at: ScrollToOptions) => { to(at.top ?? 0); }) as never);
  vi.stubGlobal("ResizeObserver", class {
    constructor(private readonly run: () => void) {}
    observe() { observers.add(this.run); }
    disconnect() { observers.delete(this.run); }
  });
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(() => height);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(500);
  const grow = (to: number) => { height = to; };
  const frame = () => {
    if (moved) {
      moved = false;
      page.dispatchEvent(new Event("scroll"));
    }
    for (const run of [...observers]) run();
  };
  return { to, grow, frame };
}

describe("the place of each target", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  const a = { ...snap, scroll: { x: 0, y: 900 } };

  async function opened(first: object = snap) {
    const sdk = await loadSDK();
    const doc = scrolling(sdk.page);
    sdk.deliver("snapshot", first);
    const saved = () => sdk.named.filter((m) => m.type === "cf:view:scroll").map(({ instance, y }) => [(instance as string).at(-4), y]);
    return { ...sdk, ...doc, saved };
  }

  it("starts at the top, and does not save its own jump there", async () => {
    const { deliver, to, frame, saved } = await opened();
    to(300);
    frame();
    expect(saved()).toEqual([["a", 300]]);
    deliver("snapshot", next);
    expect(window.scrollY).toBe(0);
    frame();
    expect(saved()).toEqual([["a", 300]]);
    to(40);
    frame();
    expect(saved()).toEqual([["a", 300], ["b", 40]]);
    // Back to the top is a place like any other.
    to(0);
    frame();
    expect(saved().at(-1)).toEqual(["b", 0]);
  });

  it("gives up the old target's place with the old target", async () => {
    const { deliver, grow, frame, saved } = await opened();
    // The content that A's place needs has not come yet.
    grow(600);
    deliver("snapshot", { ...a, instance: "reader/file/file:1:/w/0.ts" });
    frame();
    deliver("snapshot", next);
    grow(5000);
    frame();
    frame();
    expect(window.scrollY).toBe(0);
    expect(saved()).toEqual([]);
  });

  describe("while an image is to come", () => {
    async function waiting() {
      const image = document.body.appendChild(document.createElement("img"));
      let complete = false;
      Object.defineProperty(image, "complete", { get: () => complete });
      onTestFinished(() => { image.remove(); });
      const page = await opened();
      page.grow(4000);
      page.deliver("snapshot", { ...a, instance: "reader/file/file:1:/w/0.md" });
      page.frame();
      // The event of that scroll is nobody's.
      page.frame();
      expect(window.scrollY).toBe(900);
      return { ...page, load: () => { complete = true; } };
    }

    it("keeps the place when the browser scrolls on with the text under it, and saves nothing", async () => {
      const { deliver, grow, to, frame, load, saved } = await waiting();
      grow(4700);
      to(1600);
      frame();
      expect(window.scrollY).toBe(900);
      grow(5000);
      to(1200);
      // Also for a reader who is gone before the event comes.
      deliver("snapshot", next);
      frame();
      expect(saved()).toEqual([]);
      deliver("snapshot", { ...a, instance: "reader/file/file:1:/w/0.md" });
      frame();
      expect(window.scrollY).toBe(900);
      load();
      frame();
      to(1200);
      frame();
      expect(saved()).toEqual([["0", 1200]]);
    });

    it("lets the page go to a new location", async () => {
      const { deliver, view, grow, frame } = await waiting();
      view.subscribe((s) => { if (s.location?.line) window.scrollTo({ top: s.location.line * 20 }); });
      grow(4700);
      deliver("snapshot", { ...a, instance: "reader/file/file:1:/w/0.md", version: 2, location: { line: 60, seq: 1 } });
      frame();
      expect(window.scrollY).toBe(1200);
    });

    it("follows a reader who goes on meanwhile", async () => {
      const { page, grow, to, frame, saved } = await waiting();
      to(1000);
      frame();
      grow(4700);
      to(1700);
      frame();
      expect(saved()).toEqual([["0", 1000], ["0", 1700]]);
      page.dispatchEvent(new Event("wheel"));
      frame();
      expect(window.scrollY).toBe(1700);
    });
  });

  it("leaves the page where it scrolled for the new target itself, and saves that", async () => {
    const { deliver, view, frame, saved, to } = await opened();
    to(300);
    frame();
    view.subscribe((s) => { if (s.location?.line) window.scrollTo({ top: s.location.line * 20 }); });
    deliver("snapshot", { ...next, location: { line: 60, seq: 1 }, scroll: { x: 0, y: 2000 } });
    frame();
    frame();
    expect(window.scrollY).toBe(1200);
    expect(saved()).toEqual([["a", 300], ["b", 1200]]);
  });

  it("saves the last scroll of a target for that one, though its event comes after the change", async () => {
    const { deliver, frame, saved, to } = await opened();
    to(300);
    frame();
    to(700);
    deliver("snapshot", next);
    frame();
    expect(saved()).toEqual([["a", 300], ["a", 700]]);
    deliver("snapshot", snap);
    frame();
    frame();
    expect(window.scrollY).toBe(700);
    expect(saved()).toEqual([["a", 300], ["a", 700]]);
  });
});
