import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeFile, type FakeFile } from "./testFile";
import { loadSDK } from "./testSDK";
import type { FileOptions, FileTarget } from "./view";

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const snap = {
  instance: "viewer/file/file:1:/a", version: 1, model: { path: "/a" }, state: null, draft: null,
  reads: ["file.stat", "file.read"], commands: [], actions: [], requests: [], theme: {},
};

/** A page over a disk whose files a test writes. Answers come a task after the question. */
async function openPage(disk: Record<string, FakeFile>) {
  const sdk = await loadSDK();
  const watches = new Map<number, string>();
  let held: (() => void)[] | null = null;
  let addresses = 0;
  const stat = (path: string) => ({ ok: true, data: { path, exists: path in disk, dir: false, ...(disk[path] && { etag: disk[path].etag(), size: disk[path].size() }) } });
  const tell = (path: string) => { for (const [id, at] of watches) if (at === path) sdk.deliver("resource", { id, result: stat(path) }); };
  sdk.post.mockImplementation((data) => {
    const { type, id, command, args } = data as { type: string; id: number; command: string; args?: FileTarget };
    const { path } = args ?? { path: "" };
    if (type === "cf:view:unwatchResource") watches.delete(id);
    for (const watch of type === "cf:view:watchResources" ? (data as { watches: { id: number; args: FileTarget }[] }).watches : []) {
      watches.set(watch.id, watch.args.path);
      setTimeout(() => { if (watches.has(watch.id)) sdk.deliver("resource", { id: watch.id, result: stat(watch.args.path) }); });
    }
    if (type !== "cf:view:read") return;
    const answer = () => {
      const file = disk[path];
      // A page's read of file.stat has an address of the file.
      const result = command === "file.stat" ? { ok: true, data: { ...stat(path).data, ...(file && { url: `http://x/${String(++addresses)}`, mime: "" }) } }
        : !file ? { ok: false, error: "there is no file", code: "not-found" } : file.read({ ...args, path });
      sdk.deliver("response", { id, result: result.ok ? { asked: false, exitCode: 0, message: "", ...result } : result });
    };
    if (held) held.push(answer);
    else setTimeout(answer);
  });
  sdk.deliver("snapshot", snap);
  return {
    ...sdk, watches, tell,
    /** Keeps the answers of reads back until it is called again. */
    hold() { const due = held; held = due ? null : []; for (const answer of due ?? []) answer(); },
    write(path: string, text: string) { if (disk[path]) disk[path].write(text); else disk[path] = fakeFile(text); tell(path); },
    remove(path: string) { Reflect.deleteProperty(disk, path); tell(path); },
  };
}
const soon = (check: () => void) => act(() => vi.waitFor(check));
const reads = (page: Awaited<ReturnType<typeof openPage>>) => page.counts("read");

describe("useFile", () => {
  it("has a file's text, and the next one after a change with the last one until then", async () => {
    const page = await openPage({ "/a": fakeFile("one") });
    const { result } = renderHook(() => page.useFile({ path: "/a" }));
    expect(result.current).toMatchObject({ loading: true });
    expect(result.current.data).toBeUndefined();
    await soon(() => { expect(result.current.data).toMatchObject({ text: "one", whole: true, binary: false, size: 3 }); });
    expect(result.current.data).not.toHaveProperty("mark");
    // What the watch says first is what was read.
    await act(() => new Promise((done) => { setTimeout(done, 5); }));
    expect(reads(page)).toBe(1);
    page.hold();
    page.write("/a", "two!");
    expect(result.current).toMatchObject({ loading: false, data: { text: "one" } });
    page.hold();
    await soon(() => { expect(result.current.data?.text).toBe("two!"); });
  });

  it("reads once more for changes that come during a read", async () => {
    const page = await openPage({ "/a": fakeFile("0") });
    const { result } = renderHook(() => page.useFile({ path: "/a" }));
    await soon(() => { expect(result.current.data?.text).toBe("0"); });
    page.hold();
    page.write("/a", "1");
    page.write("/a", "2");
    expect(reads(page)).toBe(2);
    page.hold();
    await soon(() => { expect(result.current.data?.text).toBe("2"); });
    page.hold();
    page.write("/a", "3");
    page.hold();
    page.write("/a", "4");
    await soon(() => { expect(result.current.data?.text).toBe("4"); });
  });

  it("says that nothing is there, keeps what was, and reads the file once it is there", async () => {
    const page = await openPage({});
    const { result } = renderHook(() => page.useFile({ path: "/a" }));
    await soon(() => { expect(result.current).toMatchObject({ loading: false, code: "not-found" }); });
    page.write("/a", "here");
    await soon(() => { expect(result.current.data?.text).toBe("here"); });
    expect(result.current.error).toBeUndefined();
    page.remove("/a");
    expect(result.current).toMatchObject({ code: "not-found", data: { text: "here" } });
    // That the path cannot be looked at now does not bring the file back.
    const say = (code: string, more: object, data?: object) => {
      act(() => { page.deliver("resource", { values: [...page.watches.keys()].map((id) => ({ id, result: { ok: false, error: code, code, ...data }, ...more })) }); });
      return result.current;
    };
    expect(say("unavailable", {}, { data: { path: "/a", exists: false, dir: false } })).toMatchObject({ code: "not-found", data: { text: "here" } });
    page.write("/a", "again");
    await soon(() => { expect(result.current.data?.text).toBe("again"); });
    expect(say("unavailable", {})).toMatchObject({ code: "unavailable", data: { text: "again" } });
    // A path that is none to read any more leaves nothing.
    expect(say("invalid", { cleared: true })).toMatchObject({ loading: false, code: "invalid" });
    expect(result.current.data).toBeUndefined();
  });

  it("reads more on request, and on to a line", async () => {
    const page = await openPage({ "/a": fakeFile("line\n".repeat(20)) });
    const { result, rerender } = renderHook(({ line }) => page.useFile({ path: "/a" }, { limit: 10, line }), { initialProps: { line: 0 } });
    await soon(() => { expect(result.current.data).toMatchObject({ text: "line\nline\n", whole: false, end: 10, size: 100 }); });
    act(() => { result.current.more(); });
    await soon(() => { expect(result.current.data?.end).toBe(20); });
    const before = reads(page);
    rerender({ line: 4 });
    expect(reads(page)).toBe(before);
    rerender({ line: 12 });
    await soon(() => { expect(result.current.data?.text.split("\n").length).toBeGreaterThanOrEqual(12); });
    act(() => { result.current.more(); });
    await soon(() => { expect(result.current.data?.whole).toBe(true); });
    const all = reads(page);
    act(() => { result.current.more(); });
    expect(reads(page)).toBe(all);
  });

  it("follows the end of a file", async () => {
    const log = fakeFile("a\nb\n");
    const page = await openPage({ "/a": log });
    const { result } = renderHook(() => page.useFile({ path: "/a" }, { from: "end" }));
    await soon(() => { expect(result.current.data?.text).toBe("a\nb\n"); });
    page.write("/a", "a\nb\nc\n");
    await soon(() => { expect(result.current.data?.text).toBe("a\nb\nc\n"); });
    expect(log.asked.map((a) => !!a.tail)).toEqual([true, false]);
    act(() => { result.current.reload(); });
    await soon(() => { expect(log.asked.at(-1)?.tail).toBe(true); });
  });

  it("has bytes, also of a binary file", async () => {
    const page = await openPage({ "/a": fakeFile(Uint8Array.of(0, 255, 7)), "/b": fakeFile("hé") });
    const { result, rerender } = renderHook(({ path }) => page.useFile({ path }, { as: "bytes" }), { initialProps: { path: "/a" } });
    await soon(() => { expect(result.current.data).toMatchObject({ bytes: Uint8Array.of(0, 255, 7), binary: true, whole: true }); });
    rerender({ path: "/b" });
    await soon(() => { expect(result.current.data?.bytes).toEqual(Uint8Array.of(104, 195, 169)); });
  });

  it("starts anew for another file, and reads nothing for none", async () => {
    const page = await openPage({ "/a": fakeFile("a"), "/b": fakeFile("b") });
    const seen: string[] = [];
    const { result, rerender } = renderHook(({ path, from }: { path: string | null; from: FileOptions["from"] }) => {
      const file = page.useFile(path === null ? null : { path }, { from });
      seen.push(`${path ?? "none"} ${file.data?.text ?? "-"}`);
      return file;
    }, { initialProps: { path: "/a", from: "start" } });
    await soon(() => { expect(result.current.data?.text).toBe("a"); });
    rerender({ path: "/b", from: "start" });
    expect(result.current).toMatchObject({ loading: true });
    await soon(() => { expect(result.current.data?.text).toBe("b"); });
    expect(seen).not.toContain("/b a");
    rerender({ path: null, from: "start" });
    expect(result.current).toMatchObject({ loading: false });
    expect(result.current.data).toBeUndefined();
    await Promise.resolve();
    expect(page.watches.size).toBe(0);
  });

  it.each([["another file", "/b"], ["the same file", "/a"]])("follows a page that is given another target, with %s", async (_, path) => {
    const page = await openPage({ "/a": fakeFile("a"), "/b": fakeFile("b") });
    const seen: string[] = [];
    const { result } = renderHook(() => {
      const at = page.useView<{ path: string }>()?.model.path ?? "";
      const file = page.useFile({ path: at });
      seen.push(`${at} ${file.data?.text ?? "-"} ${file.error ?? ""}`.trim());
      return file;
    });
    await soon(() => { expect(result.current.data?.text).toBe("a"); });
    // Also one whose read is under way, which the change ends.
    page.hold();
    page.write("/a", "late");
    page.watches.clear(); // The shell drops those of the old target.
    page.deliver("snapshot", { ...snap, instance: "viewer/file/file:2:" + path, model: { path } });
    await soon(() => { expect(page.view.getSnapshot()?.instance).toBe("viewer/file/file:2:" + path); });
    page.hold();
    await soon(() => { expect(result.current.data?.text).toBe(path === "/a" ? "late" : "b"); });
    expect(seen.filter((s) => s.startsWith("/b a") || s.includes("target"))).toEqual([]);
    expect([...page.watches.values()]).toEqual([path]);
  });

  it("holds nothing of the files that a page has left, however many and however fast", async () => {
    const paths = Array.from({ length: 8 }, (_, i) => `/${String(i)}`);
    const page = await openPage(Object.fromEntries([...paths, "/a"].map((path) => [path, fakeFile(`text of ${path}`)])));
    const wrong: string[] = [];
    const { result } = renderHook(() => {
      const at = page.useView<{ path: string }>()?.model.path ?? "";
      const file = page.useFile({ path: at });
      const address = page.useFileUrl({ path: at });
      if ((file.data && file.data.text !== `text of ${at}`) || file.error || address.error) wrong.push(`${at}: ${file.data?.text ?? ""} ${file.error ?? ""} ${address.error ?? ""}`);
      return { at, file, address };
    });
    const go = (path: string) => { page.deliver("snapshot", { ...snap, instance: "viewer/file/file:1:" + path, model: { path } }); };
    const arrived = (path: string) => soon(() => { expect(result.current.at).toBe(path); });
    await soon(() => { expect(result.current.file.data && result.current.address.data).toBeTruthy(); });
    // Each is left while it is read. The text and the address share the watch.
    page.hold();
    for (const path of paths) {
      page.watches.clear(); // The shell drops those of the old target.
      go(path);
      await arrived(path);
      expect(result.current).toMatchObject({ file: { loading: true }, address: { loading: true } });
      expect([...page.watches.values()]).toEqual([path]);
    }
    // And some that nothing was read of, back to the one that was.
    page.watches.clear();
    for (const path of ["/a", "/3", "/a"]) go(path);
    await arrived("/a");
    // Now all that was asked for is answered, also for the files that were left.
    page.hold();
    await soon(() => { expect(result.current).toMatchObject({ file: { data: { text: "text of /a" } }, address: { loading: false } }); });
    expect([...page.watches.values()]).toEqual(["/a"]);
    expect(wrong).toEqual([]);
    const before = reads(page);
    page.write("/3", "changed");
    expect(reads(page)).toBe(before);
  });

  it("still reads a file that it cannot watch, and says so", async () => {
    const page = await openPage({ "/a": fakeFile("a") });
    for (let i = 0; i < 1000; i++) page.view.watch("file.stat", { path: `/other/${String(i)}` }, () => {});
    const { result } = renderHook(() => page.useFile({ path: "/a" }));
    await soon(() => { expect(result.current.data?.text).toBe("a"); });
    expect(result.current.error).toMatch(/already has 1000 watches/);
  });
});

describe("useFileUrl", () => {
  it("has another address after a change, and one more for one that does not load", async () => {
    const page = await openPage({ "/a": fakeFile("x") });
    const { result } = renderHook(() => page.useFileUrl({ path: "/a" }));
    const { onError } = result.current;
    act(onError);
    await soon(() => { expect(result.current.data?.url).toBe("http://x/1"); });
    page.write("/a", "y");
    await soon(() => { expect(result.current.data?.url).toBe("http://x/2"); });
    act(() => { result.current.onError(); });
    await soon(() => { expect(result.current.data?.url).toBe("http://x/3"); });
    act(() => { result.current.onError(); });
    expect(reads(page)).toBe(3);
    page.write("/a", "z");
    await soon(() => { expect(result.current.data?.url).toBe("http://x/4"); });
    act(() => { result.current.onError(); });
    await soon(() => { expect(result.current.data?.url).toBe("http://x/5"); });
  });
});
