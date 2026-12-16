import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { pageOperations } from "../api/pageOperations";
import { Sortable } from "./Sortable";
import { loadSDK } from "./testSDK";
import type { PageReads, ReadOptions } from "./view";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("the plugin SDK and injected client", () => {
  it("takes an abort signal or options after the arguments of every read", () => {
    type Last<T extends unknown[]> = Required<T> extends [...unknown[], infer L] ? L : never;
    expectTypeOf<{ [K in keyof PageReads]: Last<PageReads[K][0]> }[keyof PageReads]>().toEqualTypeOf<AbortSignal | ReadOptions>();
  });

  it("ignores snapshots and replies sent through window.postMessage", async () => {
    const { page, view, deliver } = await loadSDK();
    const snap = { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} };
    function broadcast(data: object) {
      page.dispatchEvent(new MessageEvent("message", { source: window, data }));
    }
    broadcast({ type: "cf:view:snapshot", ...snap });
    expect(view.getSnapshot()).toBeNull();
    deliver("snapshot", snap);
    const pending = view.read("pr.detail", { repo: "org/repo", number: 1 });
    broadcast({ type: "cf:view:response", id: 1, result: { ok: true, data: "wrong" } });
    deliver("response", { id: 1, result: { ok: true, data: "right" } });
    expect(await pending).toMatchObject({ ok: true, data: "right" });
  });

  it("prefetches for the target it is on, and ends that; the old call does the same", async () => {
    const { view, deliver, counts, post } = await loadSDK();
    const target = { repo: "a/b", number: 4 };
    view.prefetch("pr.detail", target)(); // too early, and only a hint
    expect(counts("prefetch")).toBe(0);
    deliver("snapshot", { instance: "demo", version: 2, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} });
    const sent = (from: number) => post.mock.calls.slice(from).map(([msg]) => msg as Record<string, unknown>);
    let from = post.mock.calls.length;
    view.prefetch("pr.detail", target)();
    const asked = { type: "cf:view:prefetch", version: 2, command: "pr.detail", args: target };
    expect(sent(from)).toEqual([{ ...asked, id: expect.any(Number) as number }, { type: "cf:view:endPrefetch", id: sent(from)[0]?.id }]);
    from = post.mock.calls.length;
    const next = { ...target, number: 5 };
    const old = view as unknown as Record<"prefetchPullRequest", (target: object | null) => void>; // deprecated
    for (const of of [target, next, null]) old.prefetchPullRequest(of);
    const messages = sent(from);
    expect(messages).toMatchObject([asked, { type: "cf:view:endPrefetch", id: messages[0]?.id }, { ...asked, args: next }, { type: "cf:view:endPrefetch", id: messages[2]?.id }]);
  });

  it("says in the page's errors what it cannot prefetch, and goes on", async () => {
    const { view, deliver, post } = await loadSDK();
    deliver("snapshot", { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} });
    const prefetch = (name: string, args?: object) => (view.prefetch as (name: string, args?: object) => () => void)(name, args);
    const errors = () => post.mock.calls.map(([msg]) => msg as Record<string, unknown>).filter(m => m.type === "cf:view:error").map(m => m.message);
    prefetch("pr.merge")();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    prefetch("pr.detail", cyclic)();
    deliver("prefetchRefused", { error: "git.compare cannot be prefetched" });
    expect(errors()).toEqual(["prefetch: pr.merge is unavailable", "prefetch: invalid arguments", "prefetch: git.compare cannot be prefetched"]);
  });

  it("reassembles bytes across parts, pins the patch and reads file flags", async () => {
    const { readPullRequestDiff, readPullRequestFile, deliver, post } = await loadSDK();
    const target = { repo: "o/r", number: 3, headSha: "abc" };
    deliver("snapshot", { instance: "demo", version: 1, reads: ["pr.diff", "pr.file"], commands: [], events: [], actions: [], theme: {} });
    const data = { headSha: "abc", baseSha: "def", truncated: true, revision: "hash" };
    function part(id: number, contents: string, more: boolean, revision = "hash") {
      deliver("response", { id, result: { ok: true, asked: false, exitCode: 0, data: { ...data, contents, more, revision } } });
    }
    const reading = readPullRequestDiff(target);
    part(1, "8J8=", true);
    await Promise.resolve();
    expect(post.mock.calls.at(-1)?.[0]).toMatchObject({ command: "pr.diff", args: { ...target, revision: "hash", part: 1 } });
    part(2, "mIA=", false);
    expect(await reading).toEqual({ text: "😀", baseSha: "def", headSha: "abc", truncated: true });
    const next = readPullRequestDiff(target);
    part(3, "YQ==", true);
    await Promise.resolve();
    part(4, "Yg==", false, "different");
    await expect(next).rejects.toThrow("changed");
    const file = readPullRequestFile({ ...target, path: "hello" });
    deliver("response", { id: 5, result: { ok: true, asked: false, exitCode: 0,
      data: { contents: "YWJj", binary: true, truncated: true, notFound: false } } });
    expect(await file).toEqual({ text: "", binary: true, truncated: true, notFound: false });
    await expect(readPullRequestDiff(target, AbortSignal.abort())).rejects.toThrow();
  });

  it("distinguishes a selected host view from an explicit plugin tab", async () => {
    const { view, deliver } = await loadSDK();
    const base = { instance: "demo/queue/global", model: {}, version: 1, reads: [], commands: [], actions: [], events: [], theme: {} };
    deliver("snapshot", { ...base, inHostTab: true });
    expect(view.getSnapshot()?.inHostTab).toBe(true);
    deliver("snapshot", { ...base, version: 2, inHostTab: false });
    expect(view.getSnapshot()?.inHostTab).toBe(false);
  });

  it("keys React snapshots by target, keeps data on a failed refresh and drops it when switching", async () => {
    const { useResource, deliver, counts, post } = await loadSDK();
    const live = renderHook((number: number) => useResource("pr.detail", number ? { repo: "org/repo", number } : null), { initialProps: 4 });
    expect(live.result.current).toEqual({ loading: true });
    expect(counts("watchResource")).toBe(0);
    deliver("snapshot", { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} });
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:watchResource", id: 1, version: 1, command: "pr.detail", args: { repo: "org/repo", number: 4 } });
    const data = { detail: { body: "First" } };
    deliver("resource", { id: 1, result: { ok: true, data } });
    expect(live.result.current).toEqual({ loading: false, data });
    live.rerender(4);
    expect(counts("watchResource")).toBe(1);
    deliver("resource", { id: 1, result: { ok: false, error: "Offline", code: "unavailable" } });
    expect(live.result.current).toEqual({ loading: false, data, error: "Offline", code: "unavailable" });
    deliver("resource", { id: 1, result: { ok: false, error: "Denied", revoked: true } });
    expect(live.result.current).toEqual({ loading: false, error: "Denied" });
    live.rerender(7);
    await Promise.resolve();
    expect(counts("unwatchResource")).toBe(1);
    expect(counts("watchResource")).toBe(2);
    deliver("resource", { id: 1, result: { ok: true, data } });
    expect(live.result.current).toEqual({ loading: true });
    live.rerender(0);
    expect(live.result.current).toEqual({ loading: false });
    await Promise.resolve();
    expect(counts("unwatchResource")).toBe(2);
  });

  it("subscribes again for other fields, and not for the same ones written anew or in another order", async () => {
    const { useResource, deliver, sent } = await loadSDK();
    deliver("snapshot", { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} });
    type Fields = Parameters<typeof useResource<"pr.detail", "detail.body" | "detail.fetchedAt">>[2];
    const live = renderHook((select: Fields) => useResource("pr.detail", { repo: "org/repo", number: 4 }, select && [...select]), { initialProps: ["detail.fetchedAt", "detail.body"] as Fields });
    const selected = () => sent("watchResource").map(({ select }) => select);
    expect(selected()).toEqual([["detail.body", "detail.fetchedAt"]]);
    const data = { detail: { body: "First" } };
    deliver("resource", { id: 1, result: { ok: true, data } });
    live.rerender(["detail.body", "detail.fetchedAt", "detail.body"]);
    expect(selected()).toHaveLength(1);
    expect(live.result.current).toEqual({ loading: false, data });
    live.rerender(["detail.body"]);
    expect(live.result.current).toEqual({ loading: true });
    live.rerender(undefined);
    expect(selected()).toEqual([["detail.body", "detail.fetchedAt"], ["detail.body"], undefined]);
    await Promise.resolve();
    expect(sent("unwatchResource")).toHaveLength(2);
  });

  it("sends the fields of a read and of a watch beside their arguments", async () => {
    const { view, deliver, post } = await loadSDK();
    deliver("snapshot", { instance: "demo", version: 1, reads: ["pr.detail"], commands: [], actions: [], events: [], theme: {} });
    const args = { repo: "a/b", number: 4 };
    const { signal } = new AbortController();
    const select = ["detail.body"] as const;
    const from = post.mock.calls.length;
    void view.read("pr.detail", args, { select });
    void view.read("pr.detail", args, { signal, select });
    void view.read("pr.detail", args, { signal });
    void view.read("pr.detail", args, signal);
    view.watch("pr.detail", args, () => {}, { select });
    view.watch("pr.detail", args, () => {});
    const read = { type: "cf:view:read", version: 1, command: "pr.detail", args };
    const watch = { ...read, type: "cf:view:watchResource" };
    expect(post.mock.calls.slice(from).map(([msg]) => ({ ...msg as object, id: 0 }))).toStrictEqual([
      { ...read, select }, { ...read, select }, read, read, { ...watch, select }, watch,
    ].map(msg => ({ ...msg, id: 0 })));
  });

  it("holds calls made before the page is connected, then sends them in order", async () => {
    const { view, deliver, counts, post } = await loadSDK();
    const read = view.read("thread.list", { limit: 1 });
    const action = view.invoke("thread.pin", { pinned: true });
    const refused = view.read("project.list");
    expect(counts("read") + counts("invoke")).toBe(0);
    deliver("snapshot", { instance: "demo", version: 3, reads: ["thread.list"], commands: ["thread.pin"], actions: [], events: [], theme: {} });
    expect(post.mock.calls.map(([msg]) => msg)).toEqual(expect.arrayContaining([
      { type: "cf:view:read", id: 1, version: 3, command: "thread.list", args: { limit: 1 } },
      { type: "cf:view:invoke", id: 2, version: 3, command: "thread.pin", args: { pinned: true } },
    ]));
    // The host's word decides once it is there.
    expect(await refused).toMatchObject({ ok: false, code: "failed" });
    deliver("response", { id: 1, result: { ok: true, data: { threads: [] } } });
    deliver("response", { id: 2, result: { ok: true } });
    expect(await read).toMatchObject({ ok: true, data: { threads: [] } });
    expect((await action).ok).toBe(true);
  });

  it("lets go of a call waiting for the connection when it is cancelled or the page never connects", async () => {
    vi.useFakeTimers();
    try {
      const { view, deliver, counts } = await loadSDK();
      const controller = new AbortController();
      const cancelled = view.read("thread.list", {}, controller.signal);
      controller.abort();
      expect(await cancelled).toEqual({ ok: false, error: "Read cancelled", reason: "cancelled" });
      const read = view.read("thread.list");
      const action = view.invoke("thread.pin", { pinned: true });
      vi.advanceTimersByTime(16000);
      expect(await read).toMatchObject({ ok: false, code: "unavailable", error: "The page did not connect to Code Foundry" });
      expect(await action).toMatchObject({ ok: false, reason: "timeout", error: "The page did not connect to Code Foundry" });
      deliver("snapshot", { instance: "demo", version: 1, reads: ["thread.list"], commands: ["thread.pin"], actions: [], events: [], theme: {} });
      expect(counts("read") + counts("invoke") + counts("cancelRead") + counts("cancelInvoke")).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("behind another tab, where the host runs no reads", () => {
    const snap = { instance: "demo", version: 1, reads: ["thread.list", "pr.detail"], commands: ["thread.pin"], actions: [], events: [], theme: {} };
    const ok = (limit: number) => ({ ok: true, data: { threads: [], limit } });
    const list = (limit: number) => ({ type: "cf:view:read", version: 1, command: "thread.list", args: { limit } });

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("keeps a read until the page is in view, however long that takes", async () => {
      const { view, deliver, sent, counts } = await loadSDK();
      deliver("snapshot", snap);
      const done = vi.fn();
      const first = view.read("thread.list", { limit: 1 });
      void first.then(done);
      deliver("held", { id: 1 });
      const second = view.read("thread.list", { limit: 2 });
      await vi.advanceTimersByTimeAsync(60 * 60_000);
      expect(done).not.toHaveBeenCalled();
      expect(counts("read")).toBe(1);
      deliver("snapshot", { ...snap, version: 2 });
      deliver("resume", {});
      // As if it were asked now.
      expect(sent("read").slice(1)).toEqual([{ ...list(1), id: 2, version: 2 }, { ...list(2), id: 3, version: 2 }]);
      deliver("response", { id: 1, result: ok(0) });
      deliver("response", { id: 2, result: ok(1) });
      deliver("response", { id: 3, result: ok(2) });
      expect(await Promise.all([first, second])).toEqual([ok(1), ok(2)]);
      void view.read("thread.list", { limit: 3 });
      expect(counts("read")).toBe(4);
    });

    it("asks once for the same read, and gives each its own answer", async () => {
      const { view, deliver, sent } = await loadSDK();
      deliver("snapshot", snap);
      const controller = new AbortController();
      const reads = [view.read("thread.list", { limit: 1 }, controller.signal)];
      deliver("held", { id: 1 });
      // More than can wait, as a watch that moves with every save would have it.
      for (let i = 0; i < 70; i++) reads.push(view.read("thread.list", { limit: 1 }));
      const other = view.read("pr.detail", { repo: "o/r", number: 1 });
      // The one that the rest wait with goes, and they do not.
      controller.abort();
      expect(await reads[0]).toMatchObject({ ok: false, reason: "cancelled" });
      deliver("resume", {});
      expect(sent("read").slice(1).map(msg => [msg.id, msg.command])).toEqual([[2, "pr.detail"], [3, "thread.list"]]);
      deliver("response", { id: 2, result: { ok: true } });
      deliver("response", { id: 3, result: ok(1) });
      expect((await other).ok).toBe(true);
      const answers = await Promise.all(reads.slice(1));
      expect(answers).toEqual(Array.from({ length: 70 }, () => ok(1)));
      expect(new Set(answers).size).toBe(70);
      // In view again, each read is one.
      void view.read("thread.list", { limit: 1 });
      void view.read("thread.list", { limit: 1 });
      expect(sent("read")).toHaveLength(5);
    });

    it("asks apart for other fields of the same read", async () => {
      const { view, deliver, sent } = await loadSDK();
      deliver("snapshot", snap);
      deliver("held", { id: 0 });
      void view.read("thread.list", { limit: 1 });
      void view.read("thread.list", { limit: 1 }, { select: ["threads.id"] });
      void view.read("thread.list", { limit: 1 }, { select: ["threads.id"] });
      void view.read("thread.list", { limit: 1 });
      deliver("resume", {});
      expect(sent("read").map(({ select }) => select)).toEqual([undefined, ["threads.id"]]);
    });

    it("does not let what waits stand in the way of an action, and drops it with its target", async () => {
      const { view, deliver, sent } = await loadSDK();
      deliver("snapshot", snap);
      const reads = Array.from({ length: 8 }, (_, limit) => view.read("thread.list", { limit }));
      for (let id = 1; id <= 6; id++) deliver("held", { id });
      void view.invoke("thread.pin", { pinned: true });
      expect(sent("invoke")).toHaveLength(1);
      const twin = view.read("thread.list", { limit: 7 });
      deliver("snapshot", { ...snap, instance: "other" });
      for (const result of await Promise.all([...reads, twin])) expect(result).toMatchObject({ ok: false, reason: "cancelled" });
      deliver("resume", {});
      expect(sent("read")).toHaveLength(6);
    });
  });

  describe("with more calls than the host runs at once", () => {
    const snap = { instance: "demo", version: 1, reads: ["thread.list"], commands: ["thread.pin"], actions: [], events: [], theme: {} };
    const ok = { ok: true, data: { threads: [] } };

    beforeEach(() => { vi.useFakeTimers(); });
    afterEach(() => { vi.useRealTimers(); });

    it("sends six reads, then each waiting one as another ends", async () => {
      const { view, deliver, post, counts } = await loadSDK();
      deliver("snapshot", snap);
      const reads = Array.from({ length: 8 }, (_, limit) => view.read("thread.list", { limit }));
      expect(counts("read")).toBe(6);
      deliver("snapshot", { ...snap, version: 2 });
      deliver("response", { id: 3, result: ok });
      expect(await reads[2]).toEqual(ok);
      expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:read", id: 7, version: 2, command: "thread.list", args: { limit: 6 } });
      // One the host never answers makes room too.
      vi.advanceTimersByTime(16000);
      expect(await reads[0]).toMatchObject({ ok: false, code: "unavailable", error: "Command timed out" });
      expect(counts("read")).toBe(8);
    });

    it("sends an action within the click that made it, however many reads wait", async () => {
      const { view, deliver, post } = await loadSDK();
      deliver("snapshot", snap);
      for (let i = 0; i < 70; i++) void view.read("thread.list");
      const pin = () => view.invoke("thread.pin", { pinned: true });
      const first = pin();
      expect(post.mock.calls.at(-1)?.[0]).toMatchObject({ type: "cf:view:invoke", id: 7 });
      void pin();
      expect(await pin()).toMatchObject({ ok: false, reason: "failed", error: "Too many actions are running" });
      deliver("response", { id: 7, result: { ok: true } });
      expect((await first).ok).toBe(true);
      void pin();
      expect(post.mock.calls.at(-1)?.[0]).toMatchObject({ type: "cf:view:invoke", id: 9 });
    });

    it("refuses a read past the 64 that wait, and drops one that is cancelled while it waits", async () => {
      const { view, deliver, counts } = await loadSDK();
      deliver("snapshot", snap);
      const controller = new AbortController();
      for (let i = 0; i < 6; i++) void view.read("thread.list");
      const waiting = view.read("thread.list", {}, controller.signal);
      for (let i = 0; i < 63; i++) void view.read("thread.list");
      expect(await view.read("thread.list")).toEqual({ ok: false, error: "Too many calls are waiting", reason: "failed", code: "unavailable" });
      controller.abort();
      expect(await waiting).toEqual({ ok: false, error: "Read cancelled", reason: "cancelled" });
      expect(counts("cancelRead")).toBe(0);
      void view.read("thread.list");
      expect(counts("read")).toBe(6);
    });

    it("starts no more than 24 reads a second", async () => {
      const { view, deliver, counts } = await loadSDK();
      deliver("snapshot", snap);
      for (let i = 0; i < 30; i++) void view.read("thread.list");
      for (let id = 1; id <= 24; id++) deliver("response", { id, result: ok });
      expect(counts("read")).toBe(24);
      vi.advanceTimersByTime(1000);
      expect(counts("read")).toBe(30);
    });
  });

  it("uses request names from the latest model and correlates out-of-order replies", async () => {
    const { view, deliver, counts, post } = await loadSDK();
    const snapshot = { instance: "counter", version: 2, reads: [], actions: ["count"], commands: [], requests: ["set-count"], events: [], theme: {} };
    deliver("snapshot", snapshot);
    expect(view.getSnapshot()?.requests).toEqual(["set-count"]);
    expect((await view.request("count", {})).ok).toBe(false);
    expect((await view.request("set-count", [])).ok).toBe(false);
    expect((await view.request("set-count", { text: "é".repeat(4096) })).ok).toBe(false);
    const a = view.request<{ previous: number }>("set-count", { count: 0 });
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:request", command: "set-count", id: 1, version: 2, args: { count: 0 } });
    const b = view.request("set-count", { count: -1 });
    deliver("snapshot", { ...snapshot, version: 3, requests: [] });
    expect((await view.request("set-count", {})).ok).toBe(false);
    expect(counts("request")).toBe(2);
    deliver("response", { id: 2, result: { ok: false, error: "Out of range" } });
    deliver("response", { id: 1, result: { ok: true, data: { previous: 4 } } });
    expect(await a).toEqual({ ok: true, data: { previous: 4 } });
    expect(await b).toMatchObject({ ok: false, error: "Out of range" });
  });

  it("sends the largest arguments an action declares and stops what the native relay would drop", async () => {
    const { view, deliver, counts } = await loadSDK();
    const largest = Math.max(...[...pageOperations.values()].filter(op => op.kind !== "read").map(op => op.argsLimit));
    deliver("snapshot", { instance: "detail", version: 1, reads: [], commands: ["pr.review"], actions: [], events: [], theme: {} });
    const args = { repo: "org/repo", number: 7, verdict: "comment", body: "" } as const;
    const body = "x".repeat(largest - JSON.stringify(args).length);
    const submit = view.invoke("pr.review", { ...args, body });
    expect(counts("invoke")).toBe(1);
    deliver("response", { id: 1, result: { ok: true } });
    expect((await submit).ok).toBe(true);
    expect(await view.invoke("pr.review", { ...args, body: body + "x" })).toMatchObject({ ok: false, reason: "failed" });
    expect(counts("invoke")).toBe(1);
  });

  it("sends a typed action without host authority and ignores its result after cancellation", async () => {
    const { view, deliver, post } = await loadSDK();
    deliver("snapshot", { instance: "board", version: 1, reads: [], commands: ["pr.close"], actions: [], events: [], theme: {} });
    const controller = new AbortController();
    const target = { repo: "a/b", number: 42 };
    const action = view.invoke("pr.close", target, controller.signal);
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:invoke", id: 1, version: 1, command: "pr.close", args: target });
    controller.abort();
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:cancelInvoke", id: 1 });
    deliver("response", { id: 1, result: { ok: true } });
    expect(await action).toMatchObject({ ok: false, reason: "cancelled" });
    const next = view.invoke("pr.close", target);
    deliver("response", { id: 2, result: { ok: false, reason: "declined", error: "Action declined" } });
    expect(await next).toMatchObject({ ok: false, reason: "declined" });
  });

  it("says yes to a command's question beside its arguments, with a signal or without", async () => {
    const { view, deliver, post } = await loadSDK();
    deliver("snapshot", { instance: "board", version: 1, reads: [], commands: ["pr.close"], actions: [], events: [], theme: {} });
    const target = { repo: "a/b", number: 42 };
    const sent = { type: "cf:view:invoke", version: 1, command: "pr.close", args: target };
    const controller = new AbortController();
    const { signal } = controller;
    void view.invoke("pr.close", target, { yes: true });
    void view.invoke("pr.close", target, { yes: false });
    void view.invoke("pr.close", target, { yes: "true" } as never);
    void view.invoke("pr.close", target, {});
    const both = view.invoke("pr.close", target, { yes: true, signal });
    const alone = view.invoke("pr.close", target, { signal });
    expect(post.mock.calls.slice(-6).map(([msg]) => msg)).toEqual([
      { ...sent, id: 1, yes: true }, { ...sent, id: 2 }, { ...sent, id: 3 }, { ...sent, id: 4 }, { ...sent, id: 5, yes: true }, { ...sent, id: 6 },
    ]);
    controller.abort();
    expect(await both).toMatchObject({ ok: false, reason: "cancelled" });
    expect(await alone).toMatchObject({ ok: false, reason: "cancelled" });
  });

  it("cancels an outstanding search, ignores late replies and releases its slot", async () => {
    const { view, deliver, counts, post } = await loadSDK();
    deliver("snapshot", { instance: "board", version: 2, reads: ["pr.reviewers"], commands: [], actions: [], events: [], theme: {} });
    const listener = vi.fn();
    const stop = view.watch("pr.viewer", {}, listener);
    expect(listener).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(listener).toHaveBeenCalledWith({ ok: false, code: "failed", error: "Resource unavailable" });
    expect(counts("watchResource")).toBe(0);
    stop();
    const controller = new AbortController();
    const args = { repo: "owner/repo", number: 8, query: "a" };
    const first = view.read("pr.reviewers", args, controller.signal);
    controller.abort();
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:cancelRead", id: 2 });
    expect(await first).toEqual({ ok: false, error: "Read cancelled", reason: "cancelled" });
    deliver("response", { id: 2, result: { ok: true, data: {} } });
    const next = view.read("pr.reviewers", { ...args, query: "ad" });
    const result = { ok: true, asked: false, exitCode: 0, data: { candidates: [] }, message: "" };
    deliver("response", { id: 3, result });
    expect(await next).toEqual(result);
  });

  it("shares a live source across late mounts, reconciles snapshots and keeps preferences local to the view", async () => {
    const { post, deliver, counts, useView, useThreads, useThread, usePreference, useDraft, useEvent, view } = await loadSDK();
    const first = renderHook(() => ({ page: useView(), rows: useThreads(), count: usePreference("count", 0), draft: useDraft("count", 0) }));
    expect(first.result.current.page).toBeNull();
    expect(first.result.current.rows).toBeNull();
    expect(counts("watch")).toBe(0);
    deliver("snapshot", { instance: "demo/board/global", model: {}, version: 1, actions: [], reads: ["thread.list"], commands: [], theme: {}, events: ["threads"], state: { color: "blue" }, draft: { count: 9 } });
    deliver("ping", { id: 42 });
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:pong", id: 42 });
    expect(first.result.current.page?.model.threadId).toBeUndefined();
    expect(counts("watch")).toBe(1);
    expect(await view.open("terminal")).toBe(false);
    expect((await view.invoke("thread.pin", { pinned: false })).ok).toBe(false);
    expect(counts("invoke")).toBe(0);
    const rows = view.read("thread.list", { status: "idle", limit: 3 });
    expect(post.mock.calls.at(-1)?.[0]).toEqual({ type: "cf:view:read", id: 1, version: 1, command: "thread.list", args: { status: "idle", limit: 3 } });
    const result = { ok: true, asked: false, exitCode: 0, message: "", data: { threads: [{ id: "thread" }] } };
    deliver("response", { id: 1, result });
    expect(await rows).toEqual(result);
    act(() => {
      first.result.current.count[1](v => v + 1);
      first.result.current.count[1](v => v + 1);
    });
    expect(first.result.current.count[0]).toBe(2);
    expect(view.getSnapshot()?.state).toEqual({ color: "blue", count: 2 });
    act(() => { first.result.current.draft[1](v => v + 1); });
    expect(first.result.current.draft[0]).toBe(10);
    expect(first.result.current.count[0]).toBe(2);
    expect(counts("draft")).toBe(1);
    expect(counts("remember")).toBe(2);
    act(() => { view.remember(null); });
    deliver("snapshot", { instance: "demo/board/global", model: {}, version: 2, actions: [], theme: {}, events: ["threads"], state: { count: 2 }, draft: { count: 9 } });
    expect(first.result.current.count[0]).toBe(0);
    expect(first.result.current.draft[0]).toBe(10);
    const list = (threadList: object) => { deliver("event", { source: "threads", snapshot: "snapshot" in threadList, event: { threadList } }); };
    list({ snapshot: { threads: [{ id: "a" }, { id: "b" }] } });
    const second = renderHook(useThreads);
    expect(second.result.current).toEqual([{ id: "a" }, { id: "b" }]);
    first.unmount();
    expect(counts("unwatch")).toBe(0);
    const single = vi.fn();
    const detail = renderHook(() => { single(); return useThread("b"); });
    const nextFrame = () => act(async () => { await new Promise(requestAnimationFrame); });
    const before = second.result.current;
    for (let i = 0; i < 1000; i++) list({ updated: { id: "a", name: String(i) } });
    expect(second.result.current).toBe(before);
    await nextFrame();
    expect(second.result.current?.[0]?.name).toBe("999");
    expect(single).toHaveBeenCalledTimes(1);
    list({ updated: { id: "a", name: "ready" } });
    list({ removedId: "b" });
    await nextFrame();
    expect(detail.result.current).toBeUndefined();
    detail.unmount();
    expect(second.result.current).toEqual([{ id: "a", name: "ready" }]);
    const seen: number[] = [];
    const other = renderHook((n: number) => { useEvent("threads", () => { seen.push(n); }); }, { initialProps: 1 });
    other.rerender(2);
    list({ updated: { id: "a", name: "old" } });
    list({ snapshot: {} });
    const empty = second.result.current;
    await nextFrame();
    expect(second.result.current).toBe(empty);
    expect(seen).toEqual([2, 2]);
    expect(second.result.current).toEqual([]);
    second.unmount();
    list({ updated: { id: "late", name: "Live" } });
    const late = renderHook(useThreads);
    expect(late.result.current).toEqual([{ id: "late", name: "Live" }]);
    late.unmount();
    other.unmount();
    expect(counts("watch")).toBe(1);
    expect(counts("unwatch")).toBe(1);
    const again = renderHook(useThreads);
    expect(again.result.current).toBeNull();
    list({ snapshot: { threads: [{ id: "a" }] } });
    list({ updated: { id: "a", name: "pending" } });
    again.unmount();
    const fresh = renderHook(() => useThread("a"));
    await nextFrame();
    expect(fresh.result.current).toBeNull();
  });

  it("clears cached artifact rows on interruption and replaces them on the next snapshot", async () => {
    const tag = document.createElement("script");
    tag.setAttribute("data-artifact", "");
    vi.spyOn(document, "currentScript", "get").mockReturnValue(tag);
    const { deliver, counts, useThread, useThreads, view } = await loadSDK();
    const raw = vi.fn(), failed = vi.fn();
    const off = view.on("threads", raw, failed);
    const rows = renderHook(useThreads);
    const first = renderHook(() => useThread("first"));
    deliver("snapshot", { instance: "artifact", version: 1, theme: {}, events: ["threads"] });
    const list = (id: string) => { deliver("event", { source: "threads", snapshot: true, event: { threadList: { snapshot: { threads: [{ id }] } } } }); };
    list("first");
    expect(first.result.current).toEqual({ id: "first" });
    expect(rows.result.current).toHaveLength(1);
    const failure = { error: "denied", revoked: true };
    deliver("eventError", { source: "threads", failure });
    expect(failed).toHaveBeenCalledWith(failure);
    expect(raw).toHaveBeenCalledTimes(1);
    expect(first.result.current).toBeNull();
    expect(rows.result.current).toBeNull();
    list("second");
    expect(first.result.current).toBeUndefined();
    expect(rows.result.current).toEqual([{ id: "second" }]);
    expect(counts("watch")).toBe(1);
    off();
    first.unmount();
    rows.unmount();
    expect(counts("unwatch")).toBe(1);
  });

  it("lets hooks join a large live feed owned by a vanilla listener", async () => {
    const { deliver, counts, useThread, useThreads, view } = await loadSDK();
    const list = (threadList: object) => { deliver("event", { source: "threads", snapshot: "snapshot" in threadList, event: { threadList } }); };
    deliver("snapshot", { instance: "demo/board/global", version: 1, theme: {}, events: ["threads"] });
    const many = Array.from({ length: 10000 }, (_, i) => ({ id: String(i) }));
    const raw = vi.fn();
    const unwatch = view.on("threads", raw);
    list({ snapshot: { threads: many } });
    list({ updated: { id: "9999", name: "latest" } });
    const tail = renderHook(() => useThread("9999"));
    expect(tail.result.current?.name).toBe("latest");
    const full = renderHook(useThreads);
    expect(full.result.current).toHaveLength(10000);
    expect(full.result.current?.at(-1)).toBe(tail.result.current);
    expect(raw).toHaveBeenCalledTimes(2);
    tail.unmount();
    full.unmount();
    expect(counts("watch")).toBe(1);
    expect(counts("unwatch")).toBe(0);
    unwatch();
  });
});

describe("Sortable", () => {
  function list(items: string[], onReorder: (keys: string[]) => void) {
    return <Sortable items={items} getLabel={(key) => key} label="Pinned" renderItem={(key) => key} onReorder={onReorder} />;
  }

  it("supports repeated keyboard moves with focus and live feedback", () => {
    function Demo() {
      const [items, set] = useState(["a", "b", "c"]);
      return list(items, set);
    }
    render(<Demo />);
    const handle = screen.getByLabelText("Move a");
    handle.focus();
    fireEvent.keyDown(handle, { key: "ArrowDown" });
    expect(screen.getByRole("status").textContent).toBe("a moved to 2 of 3");
    expect(document.activeElement).toBe(handle);
    fireEvent.keyDown(handle, { key: "End" });
    expect(document.activeElement).toBe(handle);
    expect(screen.getByRole("list").textContent).toBe("bca");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(screen.getByRole("list").textContent).toBe("abc");
  });

  it("commits once on drop and cancels on Escape, outside drops and intervening list changes", () => {
    const changed = vi.fn();
    const ui = render(list(["a", "b", "c"], changed));
    const handle = screen.getByLabelText("Move a");
    handle.setPointerCapture = vi.fn();
    const root = screen.getByRole("list");
    root.getBoundingClientRect = () => new DOMRect(0, 0, 200, 90);
    screen.getAllByRole("listitem").forEach((el, i) => { el.getBoundingClientRect = () => new DOMRect(0, 30 * i, 200, 30); });
    const at = (clientY: number) => ({ pointerId: 7, button: 0, clientX: 30, clientY });
    function begin() {
      fireEvent.pointerDown(handle, at(5));
      fireEvent.pointerMove(handle, at(85));
      expect(changed).not.toHaveBeenCalled();
    }
    begin();
    fireEvent.keyDown(handle, { key: "Escape" });
    fireEvent.pointerUp(handle, at(85));
    begin();
    fireEvent.pointerUp(handle, at(115));
    begin();
    ui.rerender(list(["a", "c", "b"], changed));
    fireEvent.pointerUp(handle, at(85));
    begin();
    fireEvent.pointerUp(handle, at(85));
    expect(changed).toHaveBeenCalledExactlyOnceWith(["c", "b", "a"]);
  });
});
