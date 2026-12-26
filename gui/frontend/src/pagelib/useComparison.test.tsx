import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComparedFile, FileChange } from "./operations";
import { loadSDK } from "./testSDK";

beforeEach(() => { vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] }); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const snap = {
  instance: "diff/1", version: 1, model: {}, state: null, draft: null,
  reads: ["diff.get", "diff.file"], commands: [], actions: [], requests: [], theme: {},
};
const target = { project: "p", worktree: "/w" };
interface Entry { base: string | null; head: string | null; status?: FileChange; oldPath?: string; binary?: boolean }
interface Ask { command: string; after?: string; path: string; side: string; etag: string }

/** A page over a checkout whose files a test writes. Answers come `ms` after the question. */
async function openPage(files: Record<string, Entry>, pageSize = 100) {
  const sdk = await loadSDK();
  const watches = new Set<number>();
  const asked: Ask[] = [];
  let revision = 0;
  const page = {
    ...sdk, watches, asked, ms: 10, hidden: false, fail: null as { error: string; code: string } | null,
    /** When the watch's first answer comes; `lagging`: a list has the checkout's etag of when it was asked, as the daemon's does. */
    watchMs: 0, lagging: false,
    /** The checkout changes, and no watch is told yet. */
    bump() { revision++; },
    count: (command: string) => asked.filter((one) => one.command === command).length,
    change(next: Record<string, Entry | null>) {
      for (const [path, entry] of Object.entries(next)) {
        if (entry) files[path] = entry;
        else Reflect.deleteProperty(files, path);
      }
      revision++;
      for (const id of watches) sdk.deliver("resource", { id, result: { ok: true, data: { etag: String(revision) } } });
    },
  };
  const at = (text: string | null) => (text === null ? "none" : `r:${text}`);
  const compare = ({ after = "0:0" }: Ask, asked: number) => {
    const [from = 0, of] = after.split(":").map(Number);
    if (from > 0 && of !== revision) return { ok: false, error: "The comparison is another one by now.", code: "changed" };
    const all = Object.entries(files).map(([path, { base, head, status = "modified", oldPath, binary = false }]): ComparedFile => ({ path, ...(oldPath && { oldPath }), status, added: 1, deleted: 1, binary, submodule: false, baseEtag: at(base), headEtag: at(head) }));
    return { ok: true, data: { base: { kind: "merge-base" }, head: { kind: "working-tree" }, items: all.slice(from, from + pageSize), more: from + pageSize < all.length, ...(from + pageSize < all.length && { next: `${String(from + pageSize)}:${String(revision)}` }), totals: { files: all.length, added: all.length, deleted: all.length }, skippedNames: 0, refusedFiles: 0, unmatchedPaths: [], etag: String(page.lagging ? asked : revision) } };
  };
  const file = ({ path, side: asked, etag: wanted }: Ask) => {
    const side = asked === "working" ? "head" : "base";
    const entry = Object.entries(files).find(([name, { oldPath }]) => (side === "base" ? oldPath ?? name : name) === path)?.[1];
    const text = entry?.[side] ?? null;
    if (at(text) !== wanted) return { ok: false, error: "The file is another one by now.", code: "changed" };
    return { ok: true, data: { exists: text !== null, etag: wanted, size: 1, binary: false, submodule: false, truncated: text === "cut", ...(text === "latin" ? { contents: btoa("caf\xe9") } : text !== null && { text }) } };
  };
  sdk.post.mockImplementation((data) => {
    const { type, id, command, args } = data as { type: string; id: number; command: string; args?: Ask };
    if (type === "cf:view:unwatchResource") watches.delete(id);
    for (const watch of type === "cf:view:watchResources" ? (data as { watches: { id: number }[] }).watches : []) {
      watches.add(watch.id);
      setTimeout(() => { sdk.deliver("resource", { id: watch.id, result: { ok: true, data: { etag: String(revision) } } }); }, page.watchMs);
    }
    if (type !== "cf:view:read" || !args) return;
    if (page.hidden) {
      setTimeout(() => { sdk.deliver("held", { id }); });
      return;
    }
    asked.push({ ...args, command });
    const then = revision;
    setTimeout(() => {
      const result = page.fail ? { ok: false, ...page.fail } : command === "diff.get" ? compare(args, then) : file(args);
      sdk.deliver("response", { id, result: result.ok ? { asked: false, exitCode: 0, message: "", ...result } : result });
    }, page.ms);
  });
  sdk.deliver("snapshot", snap);
  return page;
}
type Page = Awaited<ReturnType<typeof openPage>>;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const compare = (page: Page, more: Partial<Parameters<Page["useComparison"]>[0]> = {}) => renderHook(() => page.useComparison({ ...target, ...more })).result;

describe("useComparison", () => {
  it("has the files that differ, and reads the sides of one when it is asked to", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" }, "new.ts": { base: null, head: "cut", status: "untracked" }, "b.ts": { base: "latin", head: null, status: "deleted" }, "to.ts": { base: "x", head: "y", status: "renamed", oldPath: "from.ts" }, "pic.png": { base: "1", head: "2", binary: true } });
    const result = compare(page);
    expect(result.current).toMatchObject({ loading: true });
    await pass(20);
    expect(result.current).toMatchObject({ loading: false, data: { more: false, totals: { files: 5 } } });
    expect(page.count("diff.file")).toBe(0);
    expect(result.current.data?.items[0]).not.toHaveProperty("base");
    expect(result.current.data?.items.map(({ load }) => load !== undefined)).toEqual([true, true, true, true, false]);
    const { items: files = [] } = result.current.data ?? {};
    for (const file of files) file.load?.();
    files[0]?.load?.();
    await pass(20);
    expect(result.current.data?.items).toMatchObject([{ base: "1", head: "2" }, { base: null, head: "cut", truncated: true }, { base: "caf�", head: null }, { base: "x", head: "y" }, {}]);
    expect(result.current.data?.items.some(({ load }) => load)).toBe(false);
    expect(page.asked.filter(({ command }) => command === "diff.file").map(({ path, side }) => `${side} ${path}`)).toEqual(["merge-base a.ts", "working a.ts", "working new.ts", "merge-base b.ts", "merge-base from.ts", "working to.ts"]);
  });

  it("compares again after a change, keeps what did not change, and shows a file's last sides until the new one is read", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" }, "b.ts": { base: "1", head: "2" } });
    const result = compare(page);
    await pass(20);
    for (const file of result.current.data?.items ?? []) file.load?.();
    await pass(20);
    const before = result.current.data;
    page.change({});
    await pass(300);
    expect(page.count("diff.get")).toBe(2);
    expect(result.current.data).toBe(before);
    page.change({ "a.ts": { base: "1", head: "3" } });
    await pass(300);
    const [a, b] = result.current.data?.items ?? [];
    expect(b).toBe(before?.items[1]);
    expect(a).toMatchObject({ base: "1", head: "2" });
    expect(a?.load).toBeDefined();
    const reads = page.count("diff.file");
    a?.load?.();
    await pass(20);
    expect(result.current.data?.items[0]).toMatchObject({ base: "1", head: "3" });
    expect(result.current.data?.items[0]?.load).toBeUndefined();
    // The other side is still the same.
    expect(page.count("diff.file")).toBe(reads + 1);
  });

  it("reads the list without waiting for the watch, and once when the watch names the same state", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    page.watchMs = 30;
    const result = compare(page);
    await pass(1);
    expect(page.count("diff.get")).toBe(1);
    await pass(15);
    expect(result.current).toMatchObject({ loading: false, data: { items: [{ path: "a.ts" }] } });
    await pass(400);
    expect(page.count("diff.get")).toBe(1);
  });

  it("reads the list again when the watch's first answer names another state than the list has", async () => {
    // The list is in before the watch's first answer.
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    page.watchMs = 30;
    compare(page);
    await pass(15);
    page.bump();
    await pass(400);
    expect(page.count("diff.get")).toBe(2);
    // The watch's first answer comes while the list is read, which is of the state before it.
    const late = await openPage({ "a.ts": { base: "1", head: "2" } });
    Object.assign(late, { watchMs: 10, ms: 30, lagging: true });
    compare(late);
    await pass(5);
    late.bump();
    await pass(400);
    expect(late.count("diff.get")).toBe(2);
  });

  it("compares at the pace of the repository while it changes all the time", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    page.ms = 400;
    compare(page);
    await pass(500);
    expect(page.count("diff.get")).toBe(1);
    for (let i = 0; i < 60; i++) {
      page.change({});
      await pass(100);
    }
    // 400 ms of reading, then 1000 of rest.
    expect(page.count("diff.get")).toBeGreaterThanOrEqual(4);
    expect(page.count("diff.get")).toBeLessThanOrEqual(6);
  });

  it("shows a long list as it comes, and a later one in place of it once it is whole", async () => {
    const entries = Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`${String(i)}.ts`, { base: "1", head: "2" }]));
    const page = await openPage(entries, 10);
    const seen: string[] = [];
    const { result } = renderHook(() => {
      const state = page.useComparison(target);
      const now = `${String(state.data?.items.length)} ${String(state.data?.more)}`;
      if (seen.at(-1) !== now) seen.push(now);
      return state;
    });
    await pass(50);
    expect(seen).toEqual(["undefined undefined", "10 true", "20 true", "25 false"]);
    page.change({ "0.ts": null });
    await pass(400);
    expect(seen.slice(4)).toEqual(["24 false"]);
    expect(result.current.data?.totals.files).toBe(24);
  });

  it("starts again when the checkout changes between two parts of the list, or before a file is read", async () => {
    const entries = Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`${String(i)}.ts`, { base: "1", head: "2" }]));
    const page = await openPage(entries, 10);
    const result = compare(page);
    await pass(12);
    expect(result.current.data).toMatchObject({ more: true });
    page.change({ "0.ts": { base: "1", head: "3" } });
    await pass(400);
    expect(result.current).toMatchObject({ loading: false, data: { more: false } });
    expect(result.current.error).toBeUndefined();
    const old = result.current.data?.items[0];
    page.change({ "0.ts": { base: "1", head: "4" } });
    old?.load?.();
    await pass(400);
    expect(result.current.data?.items[0]?.error).toBeUndefined();
    result.current.data?.items[0]?.load?.();
    await pass(20);
    expect(result.current.data?.items[0]).toMatchObject({ base: "1", head: "4" });
  });

  it("waits behind another tab without an error, and is up to date once the tab is back", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    const result = compare(page);
    await pass(20);
    page.hidden = true;
    // Its sides are asked for, and then it is another file.
    result.current.data?.items[0]?.load?.();
    page.change({ "a.ts": { base: "1", head: "3" } });
    await pass(60_000);
    page.change({ "b.ts": { base: "1", head: "2" } });
    await pass(1000);
    expect(result.current).toMatchObject({ loading: false, data: { items: [{ path: "a.ts", headEtag: "r:2" }] } });
    page.hidden = false;
    page.deliver("resume", {});
    await pass(20);
    expect(result.current.data?.items).toMatchObject([{ path: "a.ts", headEtag: "r:3" }, { path: "b.ts" }]);
    await pass(4000);
    result.current.data?.items[0]?.load?.();
    await pass(20);
    expect(result.current.data?.items[0]).toMatchObject({ base: "1", head: "3" });
    expect(result.current.error ?? result.current.data?.items[0]?.error).toBeUndefined();
    // The first, the one that waited, and one for the change that came while it did.
    expect(page.count("diff.get")).toBe(3);
  });

  it("tells a failure as one, never as no changes, and keeps what was", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    page.fail = { error: "Git took more than 15 seconds.", code: "failed" };
    const result = compare(page);
    await pass(20);
    expect(result.current).toMatchObject({ loading: false, error: "Git took more than 15 seconds.", code: "failed" });
    expect(result.current.data).toBeUndefined();
    page.fail = null;
    act(() => { result.current.reload(); });
    await pass(20);
    expect(result.current.error).toBeUndefined();
    expect(result.current.data?.items).toHaveLength(1);
    page.fail = { error: "No.", code: "failed" };
    page.change({});
    await pass(300);
    expect(result.current).toMatchObject({ error: "No.", data: { items: [{ path: "a.ts" }] } });
  });

  it("keeps what was while the checkout cannot be followed, and has nothing once it is gone", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    const result = compare(page);
    await pass(20);
    const say = (code: string, more: object = {}, data?: object) => {
      act(() => { page.deliver("resource", { values: [...page.watches].map((id) => ({ id, result: { ok: false, error: code, code, ...data }, ...more })) }); });
      return result.current;
    };
    expect(say("unavailable", {}, { data: { etag: "0" } })).toMatchObject({ code: "unavailable", data: { items: [{ path: "a.ts" }] } });
    page.change({});
    await pass(300); // a comparison is under way
    expect(say("not-found", { cleared: true })).toMatchObject({ loading: false, code: "not-found" });
    await pass(300);
    expect(result.current.data).toBeUndefined();
    expect(say("unavailable", { cleared: true }).data).toBeUndefined();
    act(() => { page.change({}); });
    await pass(300);
    expect(result.current).toMatchObject({ data: { items: [{ path: "a.ts" }] } });
    expect(result.current.error).toBeUndefined();
  });

  it("tells a file that could not be read, and reads it again on request", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    const result = compare(page);
    await pass(20);
    page.fail = { error: "Not now.", code: "failed" };
    const first = result.current.data?.items[0]?.load;
    first?.();
    await pass(20);
    expect(result.current.data?.items[0]).toMatchObject({ error: "Not now." });
    // The same one, so that Diff does not ask again by itself.
    expect(result.current.data?.items[0]?.load).toBe(first);
    page.fail = null;
    first?.();
    await pass(0);
    expect(result.current.data?.items[0]?.error).toBeUndefined();
    await pass(20);
    expect(result.current.data?.items[0]).toMatchObject({ base: "1", head: "2" });
  });

  it("needs no watch between two commits, nothing for null, and leaves none behind", async () => {
    const page = await openPage({ "a.ts": { base: "1", head: "2" } });
    const commit = { kind: "ref" as const, ref: "a".repeat(40) };
    const { result, rerender, unmount } = renderHook((to: Parameters<Page["useComparison"]>[0]) => page.useComparison(to), { initialProps: { ...target, base: { kind: "empty" }, head: commit } });
    await pass(20);
    expect(result.current.data?.items).toHaveLength(1);
    expect(page.watches.size).toBe(0);
    rerender({ ...target, base: commit });
    await pass(20);
    expect(page.watches.size).toBe(1);
    rerender(null);
    expect(result.current).toMatchObject({ loading: false });
    expect(result.current.data).toBeUndefined();
    unmount();
    await Promise.resolve();
    expect(page.watches.size).toBe(0);
  });
});
