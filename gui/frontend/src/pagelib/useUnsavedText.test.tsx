import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeFile, type FakeFile } from "./testFile";
import { loadSDK } from "./testSDK";
import type { FileTarget } from "./view";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); });

const snap = {
  instance: "viewer/file/file:1:/a", version: 1, model: { path: "/a" }, state: null, draft: null,
  reads: ["file.stat", "file.read", "file.unsaved"], commands: ["file.edit", "file.write", "file.discard"], actions: [], requests: [], theme: {},
};

interface Held { text: string; etag: string; base: string }
type Args = FileTarget & { text?: string; etag?: string; create?: boolean; tell?: string; saved?: boolean };

/**
 * A page over a disk and the unsaved texts that Code Foundry holds, by its rules
 * (internal/store/unsaved, commands_file_unsaved.go). Answers come a task after the question.
 */
async function openPage(disk: Record<string, FakeFile>) {
  const sdk = await loadSDK();
  const held = new Map<string, Held>();
  const watches = new Map<number, string>();
  const invoked: [string, Args][] = [];
  /** Hand-ins whose answers are lost: Code Foundry takes them, and the page hears of no answer. */
  // next: the hand-in is taken and its answer lost; untaken: neither reaches Code Foundry.
  const lose = { next: 0, untaken: 0 };
  /** How long Code Foundry takes to answer a command, by name (ms). */
  const slow: Record<string, number> = {};
  let texts = 0;
  const fileEtag = (path: string) => disk[path]?.etag() ?? "";
  const stat = (path: string) => ({ ok: true, data: { path, exists: path in disk, dir: false, unsaved: held.has(path), ...(disk[path] && { etag: disk[path].etag(), size: disk[path].size() }) } });
  const tell = (path: string) => { for (const [id, at] of watches) if (at === path) sdk.deliver("resource", { id, result: stat(path) }); };
  const changed = (error: string) => ({ ok: false, code: "changed", error });
  const textOf = (path: string) => disk[path]?.read({ path }).data?.text;
  function run(command: string, { path, text, etag, create, tell: asked, saved }: Args): { ok: boolean; data?: unknown; code?: string; error?: string } {
    const h = held.get(path);
    if (command === "file.edit") {
      if (h && etag !== h.etag) return changed("newer unsaved text is held");
      const base = h ? h.base : (etag ?? "").split("~")[0] ?? "";
      if (base !== "" && base === fileEtag(path) && textOf(path) === text) {
        held.delete(path);
        tell(path);
        return { ok: true, data: { path, etag: base } };
      }
      const next = { text: text ?? "", etag: `${base}~${String(++texts)}`, base };
      held.set(path, next);
      if (!h) tell(path);
      return { ok: true, data: { path, etag: next.etag } };
    }
    if (command === "file.discard") {
      if (!h) return { ok: true, data: { path, discarded: false } };
      if (etag && etag !== h.etag) return changed("newer unsaved text is held");
      held.delete(path);
      tell(path);
      return { ok: true, data: { path, discarded: true } };
    }
    if (command === "file.write") {
      if (saved) return { ok: true, data: { path, etag: fileEtag(path), size: disk[path]?.size() ?? 0, created: false, unsaved: !!h } };
      if (!h) return changed("no unsaved text is held");
      const over = create ? "" : (etag ?? h.base);
      if (fileEtag(path) !== over) return changed(`the file is ${fileEtag(path)} now`);
      if (disk[path]) disk[path].write(h.text);
      else disk[path] = fakeFile(h.text);
      held.delete(path);
      tell(path);
      return { ok: true, data: { path, etag: fileEtag(path), size: disk[path].size(), created: over === "", unsaved: false, ...(asked && { told: asked }) } };
    }
    return { ok: false, code: "invalid", error: `no ${command}` };
  }
  sdk.post.mockImplementation((data) => {
    const { type, id, command, args } = data as { type: string; id: number; command: string; args?: Args };
    const target = args ?? { path: "" };
    if (type === "cf:view:unwatchResource") watches.delete(id);
    for (const watch of type === "cf:view:watchResources" ? (data as { watches: { id: number; args: Args }[] }).watches : []) {
      watches.set(watch.id, watch.args.path);
      setTimeout(() => { if (watches.has(watch.id)) sdk.deliver("resource", { id: watch.id, result: stat(watch.args.path) }); });
    }
    if (type === "cf:view:invoke") {
      invoked.push([command, target]);
      if (command === "file.edit" && lose.untaken > 0) {
        lose.untaken--;
        setTimeout(() => { sdk.deliver("response", { id, result: { ok: false, code: "unavailable", error: "Code Foundry is not running" } }); });
        return;
      }
      const result = run(command, target);
      if (command === "file.edit" && lose.next > 0) {
        lose.next--;
        setTimeout(() => { sdk.deliver("response", { id, result: { ok: false, code: "unavailable", error: "Code Foundry is not running" } }); });
        return;
      }
      setTimeout(() => { sdk.deliver("response", { id, result: result.ok ? { asked: false, exitCode: 0, message: "", ...result } : result }); }, slow[command] ?? 0);
    }
    if (type !== "cf:view:read") return;
    const h = held.get(target.path);
    const file = disk[target.path];
    const result = command === "file.stat" ? stat(target.path)
      : command === "file.unsaved" ? (h ? { ok: true, data: { path: target.path, text: h.text, etag: h.etag, ...(h.base && { base: h.base }) } } : { ok: false, code: "not-found", error: "no unsaved text" })
      : !file ? { ok: false, error: "there is no file", code: "not-found" } : file.read(target);
    setTimeout(() => { sdk.deliver("response", { id, result: result.ok ? { asked: false, exitCode: 0, message: "", ...result } : result }); });
  });
  sdk.deliver("snapshot", snap);
  return {
    ...sdk, held, invoked, lose, slow, tell,
    /** Something else writes the file on disk. */
    write(path: string, text: string) { if (disk[path]) disk[path].write(text); else disk[path] = fakeFile(text); tell(path); },
    edits: () => invoked.filter(([c]) => c === "file.edit").map(([, a]) => a.text),
    /** The file's text on disk. */
    text: (path: string) => textOf(path),
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;
const soon = (check: () => void) => act(() => vi.waitFor(check));
const rest = () => act(() => new Promise((done) => { setTimeout(done, 400); }));

function editor(page: Page, options?: { create?: boolean }) {
  return renderHook(() => page.useUnsavedText({ path: "/a" }, page.useFile({ path: "/a" }), options));
}
type Shown = ReturnType<typeof editor>["result"];
const type = (result: Shown, text: string) => { act(() => { result.current.edit.onChange(text); }); };
const started = (result: Shown) => soon(() => { expect(result.current.loading).toBe(false); });

describe("useUnsavedText", () => {
  it("starts on the file, hands the text in once typing rests, and lets go when it is the file's again", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    expect(result.current).toMatchObject({ text: "one\n", unsaved: false, behind: false, conflict: null, edit: { revision: 0 } });
    type(result, "one\nt");
    type(result, "one\ntwo");
    expect(result.current.unsaved).toBe(true);
    expect(page.edits()).toEqual([]);
    await rest();
    expect(page.edits()).toEqual(["one\ntwo"]);
    expect(page.held.get("/a")?.text).toBe("one\ntwo");
    type(result, "one\n");
    expect(result.current.unsaved).toBe(false);
    await rest();
    expect(page.held.has("/a")).toBe(false);
    // Nothing is held, and the text is the file's: there is nothing to hand in.
    type(result, "one\n");
    await rest();
    expect(page.edits()).toHaveLength(2);
  });

  it("starts on what Code Foundry holds, with the file's change since", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    page.held.set("/a", { text: "mine\n", etag: "1~7", base: "1" });
    page.write("/a", "theirs\n");
    const { result } = editor(page);
    await started(result);
    expect(result.current).toMatchObject({ text: "mine\n", unsaved: true, conflict: "changed" });
    // A save is refused over the version that moved on; Overwrite writes over it.
    expect(await act(() => result.current.save())).toMatchObject({ ok: false, code: "changed" });
    expect(result.current.conflict).toBe("changed");
    expect(await act(() => result.current.overwrite())).toMatchObject({ ok: true });
    expect(page.text("/a")).toBe("mine\n");
    expect(result.current).toMatchObject({ unsaved: false, conflict: null });
  });

  it("follows a new version of the file while nothing is typed, and says so while something is", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    page.write("/a", "two\n");
    await soon(() => { expect(result.current).toMatchObject({ text: "two\n", edit: { revision: 1 }, unsaved: false }); });
    type(result, "two\nmore");
    page.write("/a", "three\n");
    await soon(() => { expect(result.current.conflict).toBe("changed"); });
    expect(result.current.text).toBe("two\n");
    // Discard takes the file as it is now.
    await act(() => result.current.discard());
    expect(result.current).toMatchObject({ text: "three\n", unsaved: false, conflict: null, edit: { revision: 2 } });
  });

  it("is behind another tab's newer text, takes it, or puts its own over it", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "mine");
    await rest();
    // Another tab hands in over the same text.
    page.held.set("/a", { text: "theirs", etag: "1~99", base: "1" });
    type(result, "mine!");
    await rest();
    expect(result.current.behind).toBe(true);
    // Behind, it hands nothing in.
    type(result, "mine!!");
    await rest();
    expect(page.held.get("/a")?.text).toBe("theirs");
    await act(() => result.current.keepMine());
    expect(result.current.behind).toBe(false);
    expect(page.held.get("/a")?.text).toBe("mine!!");
    page.held.set("/a", { text: "theirs again", etag: "1~100", base: "1" });
    type(result, "mine!!!");
    await rest();
    expect(result.current.behind).toBe(true);
    await act(() => result.current.takeNewer());
    expect(result.current).toMatchObject({ text: "theirs again", behind: false, unsaved: true, edit: { revision: 1 } });
    type(result, "theirs again, and mine");
    await rest();
    expect(page.held.get("/a")?.text).toBe("theirs again, and mine");
  });

  it("saves what is on screen, also what was typed in the last moment, and answers a request", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    expect(await act(() => result.current.save())).toEqual({ ok: true, data: null });
    type(result, "two\n");
    const saved = await act(() => result.current.save({ tell: "r-1" }));
    expect(saved).toMatchObject({ ok: true, data: { told: "r-1" } });
    expect(page.text("/a")).toBe("two\n");
    expect(page.invoked.map(([c]) => c)).toEqual(["file.edit", "file.write"]);
    expect(result.current).toMatchObject({ unsaved: false, busy: false });
    // The file the save wrote is no new version to start over on.
    await rest();
    expect(result.current.edit.revision).toBe(0);
    await act(() => result.current.save({ tell: "r-2", saved: true }));
    expect(page.invoked.at(-1)).toEqual(["file.write", { path: "/a", tell: "r-2", saved: true }]);
  });

  it("makes a file that is not there", async () => {
    const page = await openPage({});
    const { result } = editor(page, { create: true });
    await started(result);
    expect(result.current).toMatchObject({ text: "", unsaved: false });
    expect(await act(() => result.current.save())).toMatchObject({ ok: true, data: { created: true } });
    expect(page.text("/a")).toBe("");
  });

  it("hands the text in again after Code Foundry restarted, and once more if an answer was lost", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two");
    await rest();
    // A restart: nothing is held, and the file is the version the text is typed over.
    page.held.clear();
    page.tell("/a");
    await soon(() => { expect(page.held.get("/a")?.text).toBe("two"); });
    // An answer that does not come: the next hand-in goes on from what was taken.
    page.lose.next = 1;
    type(result, "three");
    await rest();
    type(result, "four");
    await rest();
    expect(page.held.get("/a")?.text).toBe("four");
    expect(result.current.behind).toBe(false);
  });

  it("saves after Code Foundry restarted before the page heard, by handing the text in again", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two\n");
    await rest();
    // A restart that the watch has not told of yet: nothing is held.
    page.held.clear();
    expect(await act(() => result.current.save())).toMatchObject({ ok: true, data: { unsaved: false } });
    expect(page.text("/a")).toBe("two\n");
    expect(page.invoked.map(([c]) => c).slice(-3)).toEqual(["file.write", "file.edit", "file.write"]);
    expect(result.current).toMatchObject({ unsaved: false, failure: null, conflict: null });
  });

  it("follows a version of the file that came after its save while the save was on its way", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two\n");
    await rest();
    page.slow["file.write"] = 1500;
    let saving: Promise<unknown> = Promise.resolve();
    act(() => { saving = result.current.save(); });
    await soon(() => { expect(page.text("/a")).toBe("two\n"); });
    // Somebody else writes the file after this save, before its answer comes.
    page.write("/a", "theirs\n");
    await rest();
    expect(result.current.busy).toBe(true);
    await act(() => saving);
    expect(result.current).toMatchObject({ text: "theirs\n", unsaved: false, conflict: null, busy: false });
  });

  it("says that the file moved on when it changed during a save and something was typed meanwhile", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two\n");
    await rest();
    page.slow["file.write"] = 1500;
    let saving: Promise<unknown> = Promise.resolve();
    act(() => { saving = result.current.save(); });
    await soon(() => { expect(page.text("/a")).toBe("two\n"); });
    type(result, "two\nthree\n");
    page.write("/a", "theirs\n");
    await rest();
    await act(() => saving);
    expect(result.current).toMatchObject({ unsaved: true, conflict: "changed", busy: false });
  });

  it("hands in again a first text that never reached Code Foundry, once it is back", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    page.lose.untaken = 1;
    type(result, "two");
    await rest();
    expect(page.held.has("/a")).toBe(false);
    page.tell("/a");
    await soon(() => { expect(page.held.get("/a")?.text).toBe("two"); });
  });

  it("hands in what was not yet when the view goes", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result, unmount } = editor(page);
    await started(result);
    type(result, "two");
    unmount();
    await soon(() => { expect(page.held.get("/a")?.text).toBe("two"); });
  });
});

