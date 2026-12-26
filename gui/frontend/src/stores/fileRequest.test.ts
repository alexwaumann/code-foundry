import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { versionStamp, type FileReadView } from "@/api/files";
import type { FileWriteView } from "@/test/fakeUnsaved";
import type { ThreadView } from "@/api/threads";
import { fileOfTab, fileTab } from "@/surfaces/fileTarget";
import { applyLayoutOp } from "@/api/layout";
import { answerAlternate, answerConfirm, useConfirmStore } from "./confirm";
import { discardDraft, editorDetached, fileEditKey, noteDraft, noteEditor, observeRead, reloadDraft, saveFile, startEdit, useFileEditStore } from "./fileEdit";
import { openFileInPanel } from "./filePanel";
import { canTell, confirmCloseFile, dismissAsk, fileFacts, presentFileSave, saveAndTell } from "./fileRequest";
import { getUiContext } from "./context";
import { findTab, shownTab, tabPlace, targetOf, type Tab } from "@/shell/host";
import { fakeLayoutState, layoutSettled, resetFakeLayout, threadSeed } from "@/test/fakeLayout";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { fakeDaemon, fakeUnsaved, resetFakeUnsaved, versionEtag } from "@/test/fakeUnsaved";
import { useLayoutStore } from "./layout";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

// The library's memory: a draft per key.
const lib = vi.hoisted(() => ({ drafts: new Map<string, string>() }));
vi.mock("@/lib/codeEditor", () => ({
  loadCodeEditor: () => Promise.resolve(),
  draftText: (k: string) => lib.drafts.get(k) ?? null,
  forgetDraft: (k: string) => {
    lib.drafts.delete(k);
  },
}));

const notes = vi.hoisted(() => vi.fn());
vi.mock("@/lib/notify", async (orig) => ({ ...(await orig<typeof import("@/lib/notify")>()), notify: notes }));

// What happened, in order: the write, and the daemon telling the thread (file.write --tell).
const calls = vi.hoisted(() => [] as string[]);
const api = vi.hoisted(() => ({ write: vi.fn(), read: vi.fn(), send: vi.fn() }));
vi.mock("@/api/files", async (orig) => ({
  ...(await orig<typeof import("@/api/files")>()),
  readFile: api.read,
}));
// The daemon holds the unsaved text, saves it through the writes the tests answer, and tells the
// thread that asked as the tests answer.
vi.mock("@/api/unsaved", async (orig) =>
  (await import("@/test/fakeUnsaved")).fakeUnsavedApi(
    await orig(),
    (...args) => {
      calls.push("write");
      return api.write(...args) as Promise<FileWriteView>;
    },
    (thread, ask) => {
      calls.push("send");
      return api.send({ thread, ask }) as Promise<unknown>;
    },
  ),
);

const SECRET = "API_KEY=sk-live-4242\n";
const ENV = "/w/.env";
const PANEL = "thread:s-1";
const ASK = { id: "ask-1", thread: "s-1", note: "Put the key on line 2" };
const view = (over: Partial<FileReadView> = {}): FileReadView => {
  const v = { path: ENV, realPath: "", mode: 0, size: 4, truncated: false, binary: false, mime: "text/plain", modifiedAtMs: 100, notFound: false, isDir: false, outsideHome: false, text: "a=1\n", lossless: true, image: null, pdf: null, ...over };
  return { ...v, etag: over.etag ?? versionEtag(v) };
};
const missing = () => view({ notFound: true, text: null, lossless: false, size: 0, modifiedAtMs: null });
const written = (over: Partial<FileWriteView> = {}): FileWriteView => ({ path: ENV, size: SECRET.length, modifiedAtMs: 200, conflict: false, notFound: false, ...over });

const target = { project: "repo", base: "/w", path: ENV, edit: true, ask: ASK };
const tabId = fileTab(target).id;
const KEY = fileEditKey(PANEL, tabId);
const edit = () => useFileEditStore.getState().sessions[KEY];
/** The request's File tab once the layout has every update sent so far. */
const tab = async (): Promise<Tab> => {
  await layoutSettled();
  const t = findTab(PANEL, tabId);
  if (!t) throw new Error("no tab");
  return t;
};

/** A thread's request open on `read`, the editor on screen, the document `text` if given. */
async function asked(text: string | null = null, read = view(), over: Partial<typeof target> = {}): Promise<void> {
  openFileInPanel(PANEL, { ...target, ...over });
  await layoutSettled();
  await startEdit(KEY, { panelKey: PANEL, tabId, base: "/w" }, read, { create: true });
  const s = edit();
  if (!s) throw new Error("no session");
  lib.drafts.set(s.stateKey, text ?? s.seed);
  noteEditor(KEY, { focus: vi.fn(), caret: () => null, select: vi.fn(), focusInPlace: vi.fn() });
  if (text !== null) noteDraft(KEY, text);
}

const sentArgs = (): unknown[] => api.send.mock.calls.map((c) => c[0] as unknown);

beforeEach(async () => {
  await resetFakeLayout(threadSeed("s-1"));
  calls.length = 0;
  lib.drafts.clear();
  api.write.mockReset();
  api.read.mockReset();
  api.send.mockReset();
  notes.mockReset();
  resetFakeUnsaved();
  api.send.mockResolvedValue({ ok: true });
  useFileEditStore.setState({ sessions: {}, held: {} });
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Set up billing", projectId: "repo", worktreePath: "/w", workspaceId: "", pendingWorktreePath: "", state: "connected", linkedPullRequests: [], agentRuns: [] } as unknown as ThreadView }, order: ["s-1"] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
});

// A tab's params update still on its way would land on the next test's layout.
afterEach(async () => {
  await layoutSettled();
});

describe("a request as the daemon writes it (file.open --edit)", () => {
  // The daemon's open_surface: the tab linked to the thread, the request whole in its params
  // (internal/command fileAskParams), the asker another thread than the tab's.
  it("the tab reads the asker and id from its params, and Save and tell answers that asker", async () => {
    useThreadsStore.setState((st) => ({ byId: { ...st.byId, "s-2": { ...st.byId["s-1"], id: "s-2", name: "Lead" } as ThreadView }, order: ["s-1", "s-2"] }));
    await applyLayoutOp({
      op: "open_surface",
      tab: { kind: "file", thread: "s-1", params: { path: ENV, project: "repo", base: "/w", edit: "1", asker: "s-2", askId: "d4e5f6a1b2c3", note: "Put the key on line 2", focus: "1" } },
      focus: true,
    });
    await layoutSettled();
    const t = await tab();
    expect(fileOfTab(t)).toMatchObject({ edit: true, ask: { id: "d4e5f6a1b2c3", thread: "s-2", note: "Put the key on line 2" } });
    await startEdit(KEY, { panelKey: PANEL, tabId, base: "/w" }, view(), { create: true });
    lib.drafts.set(edit()?.stateKey ?? "", SECRET);
    noteDraft(KEY, SECRET);
    api.write.mockResolvedValue(written());
    await expect(saveAndTell(KEY)).resolves.toBe("saved");
    expect(sentArgs()).toEqual([{ thread: "s-2", ask: "d4e5f6a1b2c3" }]);
    // The request is over: every param the daemon wrote for it goes, focus with them.
    const after = (await tab()).params;
    for (const k of ["edit", "asker", "askId", "note", "focus"]) expect(after[k]).toBeUndefined();
    expect(after.path).toBe(ENV);
  });
});

describe("Save and tell", () => {
  it("writes, then the daemon tells the thread, and the request is over", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    await expect(saveAndTell(KEY)).resolves.toBe("saved");
    expect(calls).toEqual(["write", "send"]);
    expect(sentArgs()).toEqual([{ thread: "s-1", ask: "ask-1" }]);
    expect((await tab()).params.asker).toBeUndefined();
    expect((await tab()).params.note).toBeUndefined();
    expect((await tab()).params.edit).toBeUndefined();
    expect(edit()?.dirty).toBe(false);
  });

  // What the thread is told, and that it holds nothing from the file, is the daemon's
  // (internal/command commands_file_ask_test.go).

  it("a save from another tab or window lets this band tell of it", async () => {
    await asked();
    api.write.mockResolvedValue(written());
    // The daemon records another window's save on this request.
    const { handInText, saveText } = await import("@/api/unsaved");
    await handInText(getUiContext(), ENV, SECRET, view().etag);
    await saveText(getUiContext(), ENV, {});
    expect((await tab()).params.askSaved).toBe(`${String(SECRET.length)}:200`);
    // This tab follows the disk to that version: telling writes nothing more.
    observeRead(KEY, view({ text: SECRET, size: SECRET.length, modifiedAtMs: 200 }));
    await expect(saveAndTell(KEY)).resolves.toBe("saved");
    expect(calls).toEqual(["write", "send"]);
    expect(sentArgs()).toEqual([{ thread: "s-1", ask: "ask-1" }]);
    expect((await tab()).params.asker).toBeUndefined();
  });

  it("a conflict sends nothing, and the request stands", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written({ conflict: true }));
    api.read.mockResolvedValue(view({ size: 9, modifiedAtMs: 300 }));
    await expect(saveAndTell(KEY)).resolves.toBe("conflict");
    expect(calls).toEqual(["write"]);
    expect((await tab()).params.asker).toBe("s-1");
    expect(edit()?.conflict).toBe("changed");
  });

  it("a failed write sends nothing, and the request stands", async () => {
    await asked(SECRET);
    api.write.mockRejectedValue(new Error("read-only"));
    await expect(saveAndTell(KEY)).resolves.toBe("failed");
    expect(calls).toEqual(["write"]);
    expect((await tab()).params.asker).toBe("s-1");
    expect(edit()?.failure).toContain("Could not save");
  });

  it("a send that fails leaves the save standing and says so", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error("thread s-1 not found"));
    await expect(saveAndTell(KEY)).resolves.toBe("untold");
    expect(edit()).toMatchObject({ dirty: false, failure: expect.stringContaining('Saved, but Thread "Set up billing" was not told') as string });
    expect(edit()?.failure).toContain("not found");
    expect((await tab()).params.asker).toBeUndefined();
  });

  it("a removed thread's name reaches the band cleaned and cut", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error(`thread Sess\u202eion${"x".repeat(400)} (s-1) was removed`));
    await saveAndTell(KEY);
    const failure = edit()?.failure ?? "";
    expect(failure).toContain("thread Session");
    expect(failure).not.toContain("\u202e");
    expect(failure.length).toBeLessThan(280);
  });

  it("a thread that is gone is said too, by what is left of it", async () => {
    await asked(SECRET);
    useThreadsStore.setState({ byId: {}, order: [] });
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error("no such thread"));
    await expect(saveAndTell(KEY)).resolves.toBe("untold");
    expect(edit()?.failure).toContain("Saved, but the thread was not told");
  });

  it("a removed thread: the daemon's line says so", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error("thread Set up billing (s-1) was removed at 2026-11-04 22:44:22"));
    await expect(saveAndTell(KEY)).resolves.toBe("untold");
    expect(edit()?.failure).toBe('Saved, but Thread "Set up billing" was not told: thread Set up billing (s-1) was removed at 2026-11-04 22:44:22');
  });

  it("twice in a row writes and sends once", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    await Promise.all([saveAndTell(KEY), saveAndTell(KEY)]);
    await saveAndTell(KEY);
    expect(calls).toEqual(["write", "send"]);
  });

  it("after row two's Save only tells: a write landed for this request", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    await saveFile(KEY);
    expect(calls).toEqual(["write"]);
    expect((await tab()).params.asker).toBe("s-1");
    await saveAndTell(KEY);
    expect(calls).toEqual(["write", "send"]);
  });

  it("after Overwrite too", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written({ conflict: true }));
    await saveFile(KEY);
    expect((await tab()).params.askSaved).toBeUndefined();
    api.write.mockResolvedValue(written());
    await saveFile(KEY, { force: true });
    expect((await tab()).params.askSaved).toBe(`${String(SECRET.length)}:200`);
    await expect(saveAndTell(KEY)).resolves.toBe("saved");
  });

  describe("'saved' means what is on disk is our write, since this request", () => {
    const told = () => calls.filter((c) => c.startsWith("send"));

    /** Row two's Save landed, and the request stands. */
    async function savedByRowTwo(): Promise<void> {
      await asked(SECRET);
      api.write.mockResolvedValue(written());
      await saveFile(KEY);
      expect((await tab()).params.askSaved).toBeTruthy();
      calls.length = 0;
    }

    it("saved, the file deleted, a reload: New file has nothing to tell", async () => {
      await savedByRowTwo();
      useFileEditStore.setState({ sessions: {} });
      await startEdit(KEY, { panelKey: PANEL, tabId, base: "/w" }, missing(), { create: true });
      const s = edit();
      expect(s?.creating).toBe(true);
      if (s) lib.drafts.set(s.stateKey, "");
      noteEditor(KEY, { focus: vi.fn(), caret: () => null, select: vi.fn(), focusInPlace: vi.fn() });
      presentFileSave();
      await new Promise((r) => setTimeout(r, 20));
      expect(calls).toEqual([]);
    });

    it("even a stamp that matched a blank document tells nothing", async () => {
      await asked(null, missing());
      const s = edit();
      if (!s?.view) throw new Error("no view");
      expect(canTell(s, { ...ASK, saved: versionStamp(s.view) })).toBe(false);
    });

    it("saved, more typed, an outside write, Reload: the disk holds theirs", async () => {
      await savedByRowTwo();
      const s = edit();
      if (s) lib.drafts.set(s.stateKey, "more\n");
      noteDraft(KEY, "more\n");
      observeRead(KEY, view({ text: "THEIRS=1\n", size: 9, modifiedAtMs: 300 }));
      expect(edit()?.conflict).toBe("changed");
      api.read.mockResolvedValue(view({ text: "THEIRS=1\n", size: 9, modifiedAtMs: 300 }));
      await reloadDraft(KEY);
      expect(edit()).toMatchObject({ dirty: false, conflict: null });
      await expect(saveAndTell(KEY)).resolves.toBe("skipped");
      expect(told()).toEqual([]);
    });

    it("saved, an outside write a clean document follows, cmd+S: nothing to tell", async () => {
      await savedByRowTwo();
      observeRead(KEY, view({ text: "THEIRS=1\n", size: 9, modifiedAtMs: 300 }));
      expect(edit()?.seed).toBe("THEIRS=1\n");
      presentFileSave();
      await new Promise((r) => setTimeout(r, 20));
      expect(told()).toEqual([]);
    });

    it("saved, the tab left and came back to the same version: it can still tell", async () => {
      await savedByRowTwo();
      const before = edit();
      if (before) editorDetached(KEY, before.stateKey);
      expect(edit()?.view).toBeNull();
      observeRead(KEY, view({ text: SECRET, size: SECRET.length, modifiedAtMs: 200 }));
      await expect(saveAndTell(KEY)).resolves.toBe("saved");
      expect(told()).toHaveLength(1);
    });

    it("saved, more typed, Discard: the disk is still our write", async () => {
      await savedByRowTwo();
      const s = edit();
      if (s) lib.drafts.set(s.stateKey, "more\n");
      noteDraft(KEY, "more\n");
      await discardDraft(KEY);
      await expect(saveAndTell(KEY)).resolves.toBe("saved");
    });
  });

  it("a write that failed did not land: nothing to tell", async () => {
    await asked(SECRET);
    api.write.mockRejectedValue(new Error("read-only"));
    await saveFile(KEY);
    expect((await tab()).params.askSaved).toBeUndefined();
  });

  it("on an untouched document there is nothing to say: no write, no message, and the request stands", async () => {
    await asked();
    await expect(saveAndTell(KEY)).resolves.toBe("skipped");
    expect(calls).toEqual([]);
    expect((await tab()).params.asker).toBe("s-1");
  });

  it.each([
    ["while a write is out", { busy: true }],
    ["with a conflict up", { conflict: "changed" as const }],
    ["with nothing written", { dirty: false }],
  ])("cannot run %s", async (_name, over) => {
    await asked("typed\n");
    const s = edit();
    if (!s) throw new Error("no session");
    expect(canTell(s, ASK)).toBe(true);
    expect(canTell({ ...s, ...over }, ASK)).toBe(false);
    useFileEditStore.setState({ sessions: { [KEY]: { ...s, ...over } } });
    await expect(saveAndTell(KEY)).resolves.toBe("skipped");
    expect(calls).toEqual([]);
  });

  it("a newer request that came during the write stands", async () => {
    await asked(SECRET);
    let done: (v: FileWriteView) => void = () => undefined;
    api.write.mockReturnValue(new Promise<FileWriteView>((r) => {
      done = r;
    }));
    const told = saveAndTell(KEY);
    openFileInPanel(PANEL, { ...target, ask: { ...ASK, id: "ask-2", note: "And line 3" } });
    await layoutSettled();
    done(written());
    await told;
    expect((await tab()).params.note).toBe("And line 3");
    expect((await tab()).params.askSaved).toBeUndefined();
  });

  it("a newer request whose tab update has not landed when the write answers stands", async () => {
    await asked(SECRET);
    let done: (v: FileWriteView) => void = () => undefined;
    api.write.mockReturnValue(new Promise<FileWriteView>((r) => {
      done = r;
    }));
    const told = saveAndTell(KEY);
    openFileInPanel(PANEL, { ...target, ask: { ...ASK, id: "ask-2", note: "And line 3" } });
    done(written());
    await told;
    expect((await tab()).params.note).toBe("And line 3");
  });
});

describe("fileFacts", () => {
  it("a new file through a linked folder is one too; a mode of 0 says nothing", () => {
    expect(fileFacts(view({ realPath: "/Users/me/Public/.env", mode: 0 }))).toEqual(["This path is a link: the file is really ~/Public/.env."]);
    expect(fileFacts(view({ realPath: "", mode: 0 }))).toEqual([]);
    expect(fileFacts(view({ realPath: ENV, mode: 0o600 }))).toEqual([]);
  });
});

describe("Dismiss", () => {
  it("ends the request, sends nothing, and editing goes on", async () => {
    await asked("typed\n");
    dismissAsk(KEY);
    expect((await tab()).params.asker).toBeUndefined();
    expect(edit()?.dirty).toBe(true);
    expect(calls).toEqual([]);
    api.write.mockResolvedValue(written());
    await saveAndTell(KEY);
    expect(calls).toEqual([]);
  });
});

describe("a request's life", () => {
  it("nothing of a finished request is left for a reload to find", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    await saveAndTell(KEY);
    await layoutSettled();
    const stored = JSON.stringify(fakeLayoutState());
    expect(stored).not.toContain(ASK.note);
    expect(stored).not.toContain('"asker"');
  });

  it("a repeat request shows the new note and leaves the draft alone", async () => {
    await asked("half typed\n");
    const before = edit();
    openFileInPanel(PANEL, { ...target, ask: { ...ASK, id: "ask-2", note: "Line 3 too" }, line: 3 });
    await layoutSettled();
    expect((await tab()).params.note).toBe("Line 3 too");
    expect((await tab()).params.line).toBe("3");
    expect(edit()).toBe(before);
    expect(shownTab(tabPlace(PANEL))?.id).toBe(tabId);
  });

  it("opening the file another way keeps the request", async () => {
    await asked();
    openFileInPanel(PANEL, { project: "repo", base: "/w", path: ENV, line: 7 });
    expect((await tab()).params).toMatchObject({ asker: "s-1", note: ASK.note, edit: "1", line: "7" });
  });

  it("the tab's close asks to save and tell, and that closes it having told", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    const closing = confirmCloseFile(PANEL, await tab());
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.confirmLabel).toBe("Save and tell thread");
    });
    answerConfirm(true);
    await expect(closing).resolves.toBe(true);
    expect(calls).toEqual(["write", "send"]);
  });

  it("the close dialog's Discard sends nothing", async () => {
    await asked(SECRET);
    const closing = confirmCloseFile(PANEL, await tab());
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerAlternate();
    await expect(closing).resolves.toBe(true);
    expect(calls).toEqual([]);
  });

  it("a told-nobody close keeps the tab, to say so", async () => {
    await asked(SECRET);
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error("gone"));
    const closing = confirmCloseFile(PANEL, await tab());
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(true);
    await expect(closing).resolves.toBe(false);
  });
});

describe("cmd+S", () => {
  it("on an untouched file does nothing, as anywhere, and the request stands", async () => {
    await asked();
    presentFileSave();
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toEqual([]);
    expect((await tab()).params.asker).toBe("s-1");
  });

  it("is Save and tell while the request stands, a plain save after", async () => {
    await asked("one\n");
    expect(targetOf(useUiStore.getState().selection)).toBe(PANEL);
    api.write.mockResolvedValue(written());
    presentFileSave();
    await vi.waitFor(() => {
      expect(calls).toEqual(["write", "send"]);
    });
    calls.length = 0;
    const s = edit();
    if (s) lib.drafts.set(s.stateKey, "two\n");
    noteDraft(KEY, "two\n");
    presentFileSave();
    await vi.waitFor(() => {
      expect(calls).toEqual(["write"]);
    });
  });
});

describe("a new file", () => {
  const fresh = (text: string | null = null) => asked(text, missing());

  it("is an empty document marked as such", async () => {
    await fresh();
    expect(edit()).toMatchObject({ creating: true, seed: "", dirty: false, view: { text: "", notFound: false } });
  });

  it("nothing typed can be neither saved nor told, and writes nothing", async () => {
    await fresh();
    await expect(saveAndTell(KEY)).resolves.toBe("skipped");
    await expect(saveFile(KEY)).resolves.toBe("skipped");
    expect(confirmCloseFile(PANEL, await tab())).toBe(true);
    expect(calls).toEqual([]);
  });

  it("saves with create, then tells, and is an ordinary file after", async () => {
    await fresh(SECRET);
    api.write.mockResolvedValue(written());
    await saveAndTell(KEY);
    expect(calls).toEqual(["write", "send"]);
    expect(api.write).toHaveBeenCalledWith("", ENV, SECRET, expect.anything(), { create: true });
    expect(edit()).toMatchObject({ creating: false, dirty: false });
  });

  it("a file that appeared is a conflict: nothing replaced, nothing sent", async () => {
    await fresh(SECRET);
    api.write.mockResolvedValue(written({ conflict: true }));
    api.read.mockResolvedValue(view());
    await expect(saveAndTell(KEY)).resolves.toBe("conflict");
    expect(calls).toEqual(["write"]);
    expect(edit()).toMatchObject({ conflict: "changed", creating: true, dirty: true });
  });

  it("Overwrite after that goes with force, not create", async () => {
    await fresh(SECRET);
    api.write.mockResolvedValue(written({ conflict: true }));
    api.read.mockResolvedValue(view());
    await saveFile(KEY);
    api.write.mockResolvedValue(written());
    await saveFile(KEY, { force: true });
    expect(api.write).toHaveBeenLastCalledWith("", ENV, SECRET, expect.objectContaining({ etag: "4:100" }), { force: true });
    expect(edit()).toMatchObject({ creating: false, conflict: null });
  });

  it("a read finding nothing is what it expects", async () => {
    await fresh("typed\n");
    observeRead(KEY, missing());
    expect(edit()).toMatchObject({ conflict: null, dirty: true, creating: true });
  });

  it("a read finding a file raises the conflict over a draft", async () => {
    await fresh("typed\n");
    observeRead(KEY, view());
    expect(edit()).toMatchObject({ conflict: "changed", dirty: true, creating: true });
  });

  it("a clean document follows a file that appeared, as an ordinary session", async () => {
    await fresh();
    observeRead(KEY, view());
    expect(edit()).toMatchObject({ creating: false, seed: "a=1\n", conflict: null });
  });

  it("the conflict goes if the file does", async () => {
    await fresh("typed\n");
    observeRead(KEY, view());
    observeRead(KEY, missing());
    expect(edit()).toMatchObject({ conflict: null, creating: true });
  });
});

describe("a tab whose file's text only the daemon holds", () => {
  // A plugin's view of the tab typed it: no session of the window's has it, and none is made.
  const plain = { project: "repo", base: "/w", path: ENV };
  async function held(over: Partial<typeof target> = {}): Promise<Tab> {
    openFileInPanel(PANEL, { ...plain, ...over });
    await layoutSettled();
    fakeUnsaved.edit(ENV, ENV, SECRET, versionEtag(view()));
    useFileEditStore.setState({ held: { [ENV]: ENV } });
    return tab();
  }
  const layoutId = () => Object.values(useLayoutStore.getState().tabs).find((t) => t.params.path === ENV)?.id ?? "";
  const question = () => useConfirmStore.getState().pending;

  it("asks about that text, reads nothing into the window, and Keep editing leaves the tab to its view", async () => {
    const closing = confirmCloseFile(PANEL, await held());
    if (closing === true) throw new Error("did not ask");
    expect(question()).toMatchObject({ title: "Save changes to .env?", confirmLabel: "Save", alternateLabel: "Discard", cancelLabel: "Keep editing" });
    answerConfirm(false);
    await expect(closing).resolves.toBe(false);
    expect(api.read).not.toHaveBeenCalled();
    expect(edit()).toBeUndefined();
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });

  it("Save writes what the daemon holds; with a request, Save and tell tells", async () => {
    api.write.mockResolvedValue(written());
    const closing = confirmCloseFile(PANEL, await held({ edit: true, ask: ASK }));
    expect(question()?.confirmLabel).toBe("Save and tell thread");
    answerConfirm(true);
    await expect(closing).resolves.toBe(true);
    expect(calls).toEqual(["write", "send"]);
    expect(api.write).toHaveBeenCalledWith("", ENV, SECRET, expect.anything(), {});
    expect(fakeUnsaved.has(ENV)).toBe(false);
    await vi.waitFor(() => {
      expect(useFileEditStore.getState().held).toEqual({});
    });
  });

  it("a save that fails keeps the tab and says why", async () => {
    api.write.mockResolvedValue(written({ conflict: true }));
    const closing = confirmCloseFile(PANEL, await held());
    answerConfirm(true);
    await expect(closing).resolves.toBe(false);
    expect(notes).toHaveBeenCalledWith({ level: "error", title: "Could not save .env", description: expect.stringContaining("changed since the unsaved text was typed over it") as unknown });
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });

  it("Discard drops the text once the tab has gone, as its page would hand it in again before", async () => {
    const closing = confirmCloseFile(PANEL, await held());
    answerAlternate();
    await expect(closing).resolves.toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    await vi.waitFor(() => {
      expect(fakeUnsaved.has(ENV)).toBe(false);
    });
  });

  it("Discard drops only the text it was asked about: what is handed in after stays", async () => {
    const closing = confirmCloseFile(PANEL, await held());
    answerAlternate();
    await closing;
    await vi.waitFor(() => {
      expect(calls).toEqual([]);
    });
    const was = fakeUnsaved.get(ENV)?.etag ?? "";
    await new Promise((r) => setTimeout(r, 20));
    fakeUnsaved.edit(ENV, ENV, "typed on\n", was);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.get(ENV)?.text).toBe("typed on\n");
  });

  it("Discard of a close that does not go through lapses: the text stays, also once the tab closes later without a question", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    onTestFinished(() => { vi.useRealTimers(); });
    const closing = confirmCloseFile(PANEL, await held());
    answerAlternate();
    await expect(closing).resolves.toBe(true);
    // The close failed: the tab is still there long after.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    await vi.advanceTimersByTimeAsync(20);
    expect(calls).toEqual([]);
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });

  it("another tab of the file keeps the text: no question", async () => {
    // Threads s-1 and s-3, each open.
    await resetFakeLayout("spaces");
    await held();
    openFileInPanel("thread:s-3", plain);
    await layoutSettled();
    expect(Object.values(useLayoutStore.getState().tabs).filter((t) => t.params.path === ENV)).toHaveLength(2);
    expect(confirmCloseFile(PANEL, await tab())).toBe(true);
  });

  it("the daemon out of reach: the question comes from what the window last heard, Save keeps the tab, Discard drops nothing", async () => {
    const t = await held();
    fakeDaemon.down = true;
    const saving = confirmCloseFile(PANEL, t);
    answerConfirm(true);
    await expect(saving).resolves.toBe(false);
    expect(notes).toHaveBeenCalledWith({ level: "error", title: "Could not save .env", description: "Code Foundry's daemon is not reachable." });
    const discarding = confirmCloseFile(PANEL, t);
    answerAlternate();
    await expect(discarding).resolves.toBe(true);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    fakeDaemon.down = false;
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });
});
