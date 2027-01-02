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
  /** Hand-ins that Code Foundry refuses as it would each time, untaken. */
  const refuse = { next: 0 };
  /** How long Code Foundry takes to answer a command, by name (ms). */
  const slow: Record<string, number> = {};
  let texts = 0;
  const fileEtag = (path: string) => disk[path]?.etag() ?? "";
  const stat = (path: string) => ({ ok: true, data: { path, exists: path in disk, dir: false, unsaved: held.has(path), editable: disk[path]?.editable() ?? false, ...(disk[path] && { etag: disk[path].etag(), size: disk[path].size() }) } });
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
      if (command === "file.edit" && refuse.next > 0) {
        refuse.next--;
        setTimeout(() => { sdk.deliver("response", { id, result: { ok: false, code: "not-applicable", error: "not for this file" } }); });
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
    ...sdk, held, invoked, lose, refuse, slow, tell,
    /** Something else writes the file on disk. */
    write(path: string, text: string | Uint8Array) { if (disk[path]) disk[path].write(text); else disk[path] = fakeFile(text); tell(path); },
    edits: () => invoked.filter(([c]) => c === "file.edit").map(([, a]) => a.text),
    /** The file's text on disk. */
    text: (path: string) => textOf(path),
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;
const soon = (check: () => void) => act(() => vi.waitFor(check));
const rest = () => act(() => new Promise((done) => { setTimeout(done, 400); }));

/** The hook over `useFile` of the same file, which reads at most `limit` bytes of it. */
function editor(page: Page, { create = false, limit }: { create?: boolean; limit?: number } = {}) {
  return renderHook(() => page.useUnsavedText({ path: "/a" }, page.useFile({ path: "/a" }, limit ? { limit } : {}), { create }));
}
type Shown = ReturnType<typeof editor>["result"];
const type = (result: Shown, text: string) => {
  const edit = result.current.edit;
  if (!edit) throw new Error("there is no editor to type in");
  act(() => { edit.onChange(text); });
};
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

  it("marks its tab while Code Foundry does not hold what was typed: until its hand-in is answered, behind, or not taken", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result, unmount } = editor(page);
    await started(result);
    // The mark the page gives the window, never with the text.
    const marks = () => page.sent("unheld").map(({ type, ...rest }) => { expect(type).toBe("cf:view:unheld"); return rest.on; });
    // With the keystroke itself, before a render: a close the user asks for next asks.
    const typing = result.current.edit;
    typing?.onChange("mine");
    expect(marks()).toEqual([true]);
    await act(async () => {});
    await rest();
    expect(marks()).toEqual([true, false]);
    page.held.set("/a", { text: "theirs", etag: "1~99", base: "1" });
    type(result, "mine!");
    await rest();
    expect(result.current.behind).toBe(true);
    expect(marks()).toEqual([true, false, true]);
    expect(JSON.stringify(page.sent("unheld"))).not.toContain("mine");
    await act(() => result.current.keepMine());
    expect(marks()).toEqual([true, false, true, false]);
    // A hand-in that never reached Code Foundry leaves the text here only, until one is taken.
    page.lose.untaken = 1;
    type(result, "mine!!");
    await rest();
    expect(marks()).toEqual([true, false, true, false, true]);
    type(result, "mine!!+");
    await rest();
    expect(page.held.get("/a")?.text).toBe("mine!!+");
    expect(marks()).toEqual([true, false, true, false, true, false]);
    // What is typed while a hand-in is on its way is not held by its answer.
    page.slow["file.edit"] = 200;
    type(result, "mine!!++");
    await act(() => new Promise((done) => { setTimeout(done, 350); }));
    type(result, "mine!!+++");
    await act(() => new Promise((done) => { setTimeout(done, 100); }));
    expect(page.held.get("/a")?.text).toBe("mine!!++");
    expect(marks()).toEqual([true, false, true, false, true, false, true]);
    // Its own hand-in, once answered.
    await soon(() => { expect(marks()).toEqual([true, false, true, false, true, false, true, false]); });
    expect(page.held.get("/a")?.text).toBe("mine!!+++");
    page.slow["file.edit"] = 0;
    // Text typed back to the file is no loss.
    page.held.set("/a", { text: "theirs", etag: "1~120", base: "1" });
    type(result, "mine!!!");
    await rest();
    expect(marks()).toEqual([true, false, true, false, true, false, true, false, true]);
    type(result, "one\n");
    expect(marks()).toEqual([true, false, true, false, true, false, true, false, true, false]);
    type(result, "mine?");
    unmount();
    expect(marks()).toEqual([true, false, true, false, true, false, true, false, true, false, true, false]);
  });

  it("hands in at once what was typed a moment ago when the host asks before a close, and says whether Code Foundry has it", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    const answers = () => page.sent("handedIn").map(({ id, held }) => [id, held]);
    // Nothing typed: nothing to hand in, and nothing that only the page has.
    page.deliver("handIn", { id: 1 });
    await soon(() => { expect(answers()).toEqual([[1, true]]); });
    type(result, "mine");
    const asked = performance.now();
    page.deliver("handIn", { id: 2 });
    await soon(() => { expect(answers()).toEqual([[1, true], [2, true]]); });
    // Before typing rested.
    expect(performance.now() - asked).toBeLessThan(300);
    expect(page.held.get("/a")?.text).toBe("mine");
    await rest();
    expect(page.edits()).toEqual(["mine"]);
    // Another tab's text is newer: this one is not handed in over it.
    page.held.set("/a", { text: "theirs", etag: "1~99", base: "1" });
    type(result, "mine!");
    page.deliver("handIn", { id: 3 });
    await soon(() => { expect(answers()).toEqual([[1, true], [2, true], [3, false]]); });
    expect(page.held.get("/a")?.text).toBe("theirs");
    expect(JSON.stringify(page.sent("handedIn"))).not.toContain("mine");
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
    expect(result.current.edit?.revision).toBe(0);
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

  it("goes on from its own text that the window handed in again for it after a restart", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two");
    await rest();
    const { base } = page.held.get("/a") ?? { base: "" };
    // A restart, and the window's copy of the page's text went in before the page's own.
    page.held.set("/a", { text: "two", etag: `${base}~99`, base });
    type(result, "three");
    await rest();
    expect(page.held.get("/a")).toMatchObject({ text: "three", base });
    expect(result.current).toMatchObject({ behind: false, failure: null });
    // Another text there is not its own: it is behind that one, as ever.
    page.held.set("/a", { text: "theirs", etag: `${base}~100`, base });
    type(result, "four");
    await rest();
    expect(page.held.get("/a")?.text).toBe("theirs");
    expect(result.current.behind).toBe(true);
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

  it("says why a save did not go when its hand-in did not reach Code Foundry, keeps the text, and saves it the next time", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    type(result, "two\n");
    page.lose.untaken = 1;
    expect(await act(() => result.current.save())).toMatchObject({ ok: false, error: "Code Foundry is not running" });
    expect(result.current).toMatchObject({ unsaved: true, busy: false, failure: "Could not save: Code Foundry is not running" });
    expect(page.text("/a")).toBe("one\n");
    expect(await act(() => result.current.save())).toMatchObject({ ok: true });
    expect(page.text("/a")).toBe("two\n");
    expect(result.current).toMatchObject({ unsaved: false, failure: null });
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

  it("keeps a text that Code Foundry refused as unsaved and says so, and hands it in again only once more is typed", async () => {
    const page = await openPage({ "/a": fakeFile("one\n") });
    const { result } = editor(page);
    await started(result);
    page.refuse.next = 1;
    type(result, "two");
    await rest();
    expect(result.current).toMatchObject({ unsaved: true, failure: "Only this view has these edits: not for this file" });
    expect(page.sent("unheld").at(-1)).toMatchObject({ on: true });
    // Not by itself: the file's watch saying again that nothing is held hands nothing in.
    page.tell("/a");
    await rest();
    expect(page.edits()).toEqual(["two"]);
    type(result, "two!");
    await rest();
    expect(page.held.get("/a")?.text).toBe("two!");
    expect(result.current).toMatchObject({ unsaved: true, failure: null });
    expect(page.sent("unheld").at(-1)).toMatchObject({ on: false });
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

// Text that is not the file as a whole, which a save would write over it: the first part of a
// larger file, a binary file (read as no text), and one that is not UTF-8 (read with �). The
// view reads at most LIMIT bytes, and the app edits no file larger than that.
const LIMIT = 16;
const BINARY = new Uint8Array([0x6f, 0x6e, 0x65, 0, 0x0a]);
const notWhole = [
  { what: "a part of a larger file", bytes: "0123456789\n".repeat(4), text: "0123456789\n01234" },
  { what: "a binary file", bytes: BINARY, text: "" },
  { what: "a file that is not UTF-8", bytes: new Uint8Array([0x6f, 0x6e, 0xe9, 0x0a]), text: "on\uFFFD\n" },
];

describe("useUnsavedText over what is not the file as a whole", () => {
  it.each(notWhole)("gives no editor of $what, and hands nothing in", async ({ bytes, text }) => {
    const page = await openPage({ "/a": fakeFile(bytes, LIMIT) });
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    expect(result.current).toMatchObject({ text, edit: null, unsaved: false, conflict: null });
    await rest();
    expect(page.invoked).toEqual([]);
  });

  it("gives an editor of a file that holds � as its own text", async () => {
    const page = await openPage({ "/a": fakeFile("on\uFFFD\n", LIMIT) });
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    expect(result.current).toMatchObject({ text: "on\uFFFD\n", edit: { revision: 0 }, unsaved: false });
  });

  it.each(notWhole)("with nothing typed, takes the editor away once the file is $what, and gives it back once it is text again", async ({ bytes, text }) => {
    const page = await openPage({ "/a": fakeFile("one\n", LIMIT) });
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    page.write("/a", bytes);
    await soon(() => { expect(result.current).toMatchObject({ text, edit: null, unsaved: false, conflict: null }); });
    // Nothing the page could still call starts an edit on it.
    act(() => { result.current.save().catch(() => {}); });
    await rest();
    expect(page.invoked).toEqual([]);
    page.write("/a", "two\n");
    await soon(() => { expect(result.current).toMatchObject({ text: "two\n", edit: { revision: 2 }, unsaved: false }); });
  });

  it.each(notWhole)("with text typed, says that the file is now $what, which only overwrite takes", async ({ bytes }) => {
    const page = await openPage({ "/a": fakeFile("one\n", LIMIT) });
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    type(result, "one\ntwo");
    await rest();
    page.write("/a", bytes);
    await soon(() => { expect(result.current.conflict).toBe("uneditable"); });
    expect(result.current).toMatchObject({ text: "one\n", edit: { revision: 0 }, unsaved: true });
    // A save is not over the version the text was typed over.
    expect((await act(() => result.current.save())).ok).toBe(false);
    expect(result.current.conflict).toBe("uneditable");
    expect((await act(() => result.current.overwrite())).ok).toBe(true);
    expect(page.text("/a")).toBe("one\ntwo");
    expect(result.current).toMatchObject({ unsaved: false, conflict: null, edit: { revision: 0 } });
  });

  it.each(notWhole)("with text typed, drops it and gives no editor when the user takes the file that is now $what", async ({ bytes, text }) => {
    const page = await openPage({ "/a": fakeFile("one\n", LIMIT) });
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    type(result, "one\ntwo");
    await rest();
    page.write("/a", bytes);
    await soon(() => { expect(result.current.conflict).toBe("uneditable"); });
    await act(() => result.current.discard());
    expect(page.held.has("/a")).toBe(false);
    expect(result.current).toMatchObject({ text, edit: null, unsaved: false, conflict: null });
  });

  it("starts on the text Code Foundry holds over a file that is no text to edit now", async () => {
    const page = await openPage({ "/a": fakeFile("one\n", LIMIT) });
    const first = editor(page, { limit: LIMIT });
    await started(first.result);
    type(first.result, "mine");
    await rest();
    first.unmount();
    page.write("/a", BINARY);
    const { result } = editor(page, { limit: LIMIT });
    await started(result);
    expect(result.current).toMatchObject({ text: "mine", edit: { revision: 0 }, unsaved: true, conflict: "uneditable" });
  });
});

