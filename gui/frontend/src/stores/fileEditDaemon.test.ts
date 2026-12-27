/**
 * The daemon's copy of a File tab's unsaved text (stores/fileEdit.ts, api/unsaved.ts), against a
 * fake daemon with the mock's own store (test/fakeUnsaved.ts): one test for each way a draft can
 * end, or not, that a test can show.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileReadView } from "@/api/files";
import type { FileWriteView } from "@/test/fakeUnsaved";
import { fileTab } from "@/surfaces/fileTarget";
import { findTab, openTab } from "@/shell/host";
import { layoutSettled, resetFakeLayout } from "@/test/fakeLayout";
import { fakeDaemon, fakeUnsaved, handedIn, resetFakeUnsaved, versionEtag } from "@/test/fakeUnsaved";
import { answerAlternate, useConfirmStore } from "./confirm";
import {
  HAND_IN_MS,
  discardDraft,
  dropPanelDrafts,
  editorOpening,
  fileEditKey,
  flushUnsaved,
  forgetPageTexts,
  handInPageTexts,
  handOver,
  heldChanged,
  heldFollowed,
  keepOwnText,
  keepPageText,
  noteDraft,
  noteEditor,
  observeRead,
  pageFileUnheld,
  pageTextAnswered,
  pageTextFirst,
  reloadDraft,
  resumeEdit,
  saveFile,
  startEdit,
  startUnsavedSync,
  takeHeldText,
  useFileEditStore,
  windowOnlyTexts,
} from "./fileEdit";
import { confirmCloseFile } from "./fileRequest";
import { useHealthStore } from "./health";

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

const api = vi.hoisted(() => ({ write: vi.fn(), read: vi.fn() }));
vi.mock("@/api/files", async (orig) => ({ ...(await orig<typeof import("@/api/files")>()), readFile: api.read }));
vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), (...a) => api.write(...a) as Promise<FileWriteView>));

const ENV = "/w/.env";
const view = (over: Partial<FileReadView> = {}): FileReadView => {
  const v = { path: ENV, realPath: ENV, mode: 0o600, size: 4, truncated: false, binary: false, mime: "text/plain", modifiedAtMs: 100, notFound: false, isDir: false, outsideHome: false, text: "a=1\n", lossless: true, image: null, pdf: null, ...over };
  return { ...v, etag: over.etag ?? versionEtag(v) };
};
const gone = () => view({ notFound: true, text: null, lossless: false, size: 0, modifiedAtMs: null });
const written = (over: Partial<FileWriteView> = {}): FileWriteView => ({ path: ENV, size: 5, modifiedAtMs: 200, conflict: false, notFound: false, ...over });

const tab = fileTab({ project: "", base: "/w", path: ".env" });
const A = { panelKey: "thread:s-1", tabId: tab.id, base: "/w" };
const B = { panelKey: "thread:s-3", tabId: tab.id, base: "/w" };
const KEY = fileEditKey(A.panelKey, A.tabId);
const OTHER = fileEditKey(B.panelKey, B.tabId);
const edit = (key = KEY) => useFileEditStore.getState().sessions[key];
const held = () => fakeUnsaved.get(ENV)?.text;

/** A session on screen for `target` (its tab open), its document `text`, typed. */
async function typed(text: string, target = A, read = view()): Promise<string> {
  const key = fileEditKey(target.panelKey, target.tabId);
  if (!findTab(target.panelKey, tab.id)) {
    openTab(target.panelKey, tab);
    await layoutSettled();
  }
  await startEdit(key, target, read);
  const s = edit(key);
  if (!s) throw new Error("no session");
  noteEditor(key, { focus: vi.fn(), caret: () => null, select: vi.fn(), focusInPlace: vi.fn() });
  lib.drafts.set(s.stateKey, text);
  noteDraft(key, text);
  return key;
}

/** The user types on in `key`'s document. */
function type(text: string, key = KEY): void {
  const s = edit(key);
  lib.drafts.set(s?.stateKey ?? "", text);
  noteDraft(key, text);
}

/** A window that reloaded: this one's sessions and the library's drafts are gone, the daemon's text is not. */
function reloadWindow(): void {
  useFileEditStore.setState({ sessions: {}, held: {} });
  lib.drafts.clear();
}

beforeEach(async () => {
  await resetFakeLayout("spaces");
  api.write.mockReset();
  api.read.mockReset();
  resetFakeUnsaved();
});

afterEach(async () => {
  await flushUnsaved();
  vi.useRealTimers();
  lib.drafts.clear();
  useFileEditStore.setState({ sessions: {}, held: {} });
  useConfirmStore.setState({ pending: null });
});

describe("handing the text in", () => {
  /** The tab open, then the clock the test's own (the layout's fake settles on real timers). */
  const fakeClock = async () => {
    openTab(A.panelKey, tab);
    await layoutSettled();
    vi.useFakeTimers();
  };

  it("goes once typing rests, the last text only: no call per keystroke", async () => {
    await fakeClock();
    await typed("a=2\n");
    type("a=22\n");
    type("a=222\n");
    expect(handedIn).toEqual([]);
    await vi.advanceTimersByTimeAsync(HAND_IN_MS);
    expect(handedIn.map((h) => h.text)).toEqual(["a=222\n"]);
    // Typed over the version the tab read.
    expect(fakeUnsaved.get(ENV)).toMatchObject({ base: "4:100", text: "a=222\n" });
    expect(useFileEditStore.getState().held[ENV]).toBe(ENV);
  });

  it("at once when the window hides", async () => {
    await fakeClock();
    const stop = startUnsavedSync();
    try {
      await typed("a=2\n");
      Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
      document.dispatchEvent(new Event("visibilitychange"));
      await vi.waitFor(() => {
        expect(held()).toBe("a=2\n");
      });
    } finally {
      Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
      stop();
    }
  });

  it("a document typed back to the file lets the daemon's copy go", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    type("a=1\n");
    await flushUnsaved();
    expect(fakeUnsaved.has(ENV)).toBe(false);
    expect(useFileEditStore.getState().held[ENV]).toBeUndefined();
  });

  it("a full daemon says so in the tab, which keeps the text", async () => {
    await typed("a=2\n");
    // Other files' texts take all the room: 64 MiB, two bytes short.
    const mib = "x".repeat(1 << 20);
    for (let i = 0; i < 63; i++) fakeUnsaved.edit(`/w/big${String(i)}`, "", mib, "1:1");
    fakeUnsaved.edit("/w/last", "", mib.slice(2), "1:1");
    await flushUnsaved();
    expect(edit()?.failure).toContain("Only this tab has these edits: unsaved text already takes 64 MiB");
    expect(edit()?.dirty).toBe(true);
    // Typing does not clear it; a hand-in that goes does.
    type("a=3\n");
    expect(edit()?.failure).toContain("Only this tab has these edits");
    fakeUnsaved.discard("/w/last", "");
    await flushUnsaved();
    expect(edit()?.failure).toBeNull();
    expect(held()).toBe("a=3\n");
  });
});

describe("how a draft ends", () => {
  it("save: the daemon writes what it holds and lets it go", async () => {
    await typed("a=2\n");
    api.write.mockResolvedValue(written());
    await expect(saveFile(KEY)).resolves.toBe("saved");
    expect(api.write.mock.lastCall?.[2]).toBe("a=2\n");
    expect(fakeUnsaved.has(ENV)).toBe(false);
    expect(useFileEditStore.getState().held[ENV]).toBeUndefined();
  });

  it("save conflict: nothing written, and the text stays with the tab and the daemon", async () => {
    await typed("a=2\n");
    api.write.mockResolvedValue(written({ conflict: true }));
    api.read.mockResolvedValue(view({ size: 9, modifiedAtMs: 300 }));
    await expect(saveFile(KEY)).resolves.toBe("conflict");
    expect(edit()).toMatchObject({ conflict: "changed", dirty: true });
    expect(held()).toBe("a=2\n");
  });

  it("Discard: the daemon's copy goes", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    await discardDraft(KEY);
    await flushUnsaved();
    expect(fakeUnsaved.has(ENV)).toBe(false);
  });

  it("Reload over a conflict: the daemon's copy goes", async () => {
    await typed("a=2\n");
    observeRead(KEY, view({ size: 9, modifiedAtMs: 300, text: "theirs\n" }));
    api.read.mockResolvedValue(view({ size: 9, modifiedAtMs: 300, text: "theirs\n" }));
    await reloadDraft(KEY);
    await flushUnsaved();
    expect(fakeUnsaved.has(ENV)).toBe(false);
    expect(edit()).toMatchObject({ dirty: false, seed: "theirs\n" });
  });

  it("a tab closed with Discard: gone, unless another tab shows the file", async () => {
    openTab(A.panelKey, tab);
    openTab(B.panelKey, tab);
    await layoutSettled();
    await typed("a=2\n");
    await flushUnsaved();
    const asked = confirmCloseFile(A.panelKey, tab);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerAlternate();
    await expect(asked).resolves.toBe(true);
    await flushUnsaved();
    // Thread s-3's tab shows the same file: it has the text still.
    expect(held()).toBe("a=2\n");
  });

  it("a tab closed with Discard, the only one of its file: gone", async () => {
    openTab(A.panelKey, tab);
    await layoutSettled();
    await typed("a=2\n");
    await flushUnsaved();
    const asked = confirmCloseFile(A.panelKey, tab);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerAlternate();
    await asked;
    await flushUnsaved();
    expect(fakeUnsaved.has(ENV)).toBe(false);
  });

  it("a tab that has not opened its file's text since a reload asks before it closes", async () => {
    openTab(A.panelKey, tab);
    await layoutSettled();
    await typed("a=2\n");
    await flushUnsaved();
    reloadWindow();
    useFileEditStore.setState({ held: { [ENV]: ENV } });
    api.read.mockResolvedValue(view());
    const asked = confirmCloseFile(A.panelKey, tab);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.title).toBe("Save changes to .env?");
    });
    useConfirmStore.setState({ pending: null });
  });

  it("a thread removed without a question (the CLI): its text waits in the daemon for the file's next tab", async () => {
    await typed("a=2\n");
    dropPanelDrafts(A.panelKey);
    await flushUnsaved();
    expect(edit()).toBeUndefined();
    expect(held()).toBe("a=2\n");
  });

  it("the file deleted on disk: the tab says so, and the text stays", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    observeRead(KEY, gone());
    expect(edit()).toMatchObject({ conflict: "deleted", dirty: true });
    expect(held()).toBe("a=2\n");
    // Overwrite makes the file again from what the daemon holds.
    api.write.mockResolvedValue(written());
    await expect(saveFile(KEY, { force: true })).resolves.toBe("saved");
    expect(api.write.mock.lastCall?.slice(2)).toEqual(["a=2\n", expect.anything(), { force: true }]);
  });

  it("a thread writing over it: Changed on disk, and the text stays", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    observeRead(KEY, view({ size: 7, modifiedAtMs: 150, text: "THREAD\n" }));
    expect(edit()).toMatchObject({ conflict: "changed", dirty: true });
    expect(held()).toBe("a=2\n");
    // Save does not write over the thread's version; Overwrite does, over that version only.
    api.write.mockResolvedValue(written({ conflict: true }));
    api.read.mockResolvedValue(view({ size: 7, modifiedAtMs: 150, text: "THREAD\n" }));
    await expect(saveFile(KEY)).resolves.toBe("conflict");
    expect(api.write.mock.lastCall?.[3]).toMatchObject({ etag: "4:100" });
    api.write.mockResolvedValue(written());
    await expect(saveFile(KEY, { force: true })).resolves.toBe("saved");
    expect(api.write.mock.lastCall?.[3]).toMatchObject({ etag: "7:150" });
  });
});

describe("handed over to the tab's page, as the user switches back to the built-in", () => {
  it("text not handed in yet goes at once, and the session ends with the daemon holding it for the page", async () => {
    await typed("a=2\n");
    expect(held()).toBeUndefined();
    expect(await handOver(KEY)).toBeNull();
    expect(edit()).toBeUndefined();
    expect(held()).toBe("a=2\n");
    expect(useFileEditStore.getState().held[ENV]).toBe(ENV);
  });

  it("a document typed back to the file ends, and leaves nothing behind", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    type("a=1\n");
    expect(await handOver(KEY)).toBeNull();
    expect(edit()).toBeUndefined();
    expect(fakeUnsaved.has(ENV)).toBe(false);
  });

  it("a tab behind another's newer text keeps its own, and the viewer with it", async () => {
    await typed("mine\n");
    await flushUnsaved();
    await typed("theirs\n", B);
    await flushUnsaved();
    expect(await handOver(OTHER)).toMatch(/^Another tab has newer unsaved edits/);
    expect(edit(OTHER)?.behind).toBe(true);
    expect(lib.drafts.get(edit(OTHER)?.stateKey ?? "")).toBe("theirs\n");
    expect(held()).toBe("mine\n");
  });

  it("a daemon that cannot take it, full or gone: the session keeps it", async () => {
    await typed("a=2\n");
    fakeDaemon.down = true;
    expect(await handOver(KEY)).toMatch(/^Code Foundry could not take them yet/);
    expect(edit()?.dirty).toBe(true);
    fakeDaemon.down = false;
    const mib = "x".repeat(1 << 20);
    for (let i = 0; i < 64; i++) fakeUnsaved.edit(`/w/big${String(i)}`, "", mib, "1:1");
    expect(await handOver(KEY)).toMatch(/^Code Foundry could not hold them/);
    expect(edit()?.failure).toContain("Only this tab has these edits");
    expect(lib.drafts.get(edit()?.stateKey ?? "")).toBe("a=2\n");
  });
});

describe("two tabs of one file", () => {
  it("the one that is behind is refused, says so, and loses nothing", async () => {
    await typed("mine\n");
    await flushUnsaved();
    await typed("theirs\n", B);
    await flushUnsaved();
    expect(edit(OTHER)?.behind).toBe(true);
    expect(held()).toBe("mine\n");
    expect(lib.drafts.get(edit(OTHER)?.stateKey ?? "")).toBe("theirs\n");
    // Typing in it hands in nothing while it is behind.
    type("theirs, more\n", OTHER);
    await flushUnsaved();
    expect(held()).toBe("mine\n");
  });

  it("Keep mine: its text goes in over the other", async () => {
    await typed("mine\n");
    await flushUnsaved();
    await typed("theirs\n", B);
    await flushUnsaved();
    await keepOwnText(OTHER);
    await flushUnsaved();
    expect(held()).toBe("theirs\n");
    expect(edit(OTHER)?.behind).toBe(false);
    // Now the first is behind.
    type("mine, more\n");
    await flushUnsaved();
    expect(edit()?.behind).toBe(true);
  });

  it("Use theirs: it opens on the other text", async () => {
    await typed("mine\n");
    await flushUnsaved();
    await typed("theirs\n", B);
    await flushUnsaved();
    await takeHeldText(OTHER);
    expect(edit(OTHER)).toMatchObject({ behind: false, seed: "mine\n", dirty: true, revision: 1 });
    // It goes on from there.
    type("mine, and more\n", OTHER);
    await flushUnsaved();
    expect(held()).toBe("mine, and more\n");
  });

  describe("Use theirs, typed over another version than this tab's", () => {
    // This tab read the first version; the other, the one after it, and typed it back to the first's text.
    const v2 = view({ text: "a=2\n", modifiedAtMs: 200 });
    const behind = async () => {
      await typed("a=1\n", B, v2);
      await flushUnsaved();
      expect(fakeUnsaved.get(ENV)?.base).toBe(v2.etag);
      await typed("mine\n");
      await flushUnsaved();
      expect(edit()?.behind).toBe(true);
    };

    it("is dirty against that version's own text, though it is this tab's version's", async () => {
      await behind();
      api.read.mockResolvedValue(v2);
      await takeHeldText(KEY);
      expect(edit()).toMatchObject({ behind: false, seed: "a=1\n", dirty: true, conflict: null, onDisk: v2.etag });
      expect(edit()?.view?.text).toBe("a=2\n");
      await flushUnsaved();
      expect(held()).toBe("a=1\n");
    });

    it("the file moved on since: dirty against what is there now, with the band", async () => {
      await behind();
      const v3 = view({ text: "a=3\n", modifiedAtMs: 300 });
      api.read.mockResolvedValue(v3);
      await takeHeldText(KEY);
      expect(edit()).toMatchObject({ dirty: true, conflict: "changed", onDisk: v3.etag });
      await flushUnsaved();
      expect(held()).toBe("a=1\n");
    });

    it("the file cannot be read: dirty all the same", async () => {
      await behind();
      api.read.mockRejectedValue(new Error("unreadable"));
      await takeHeldText(KEY);
      expect(edit()).toMatchObject({ behind: false, seed: "a=1\n", dirty: true });
      await flushUnsaved();
      expect(held()).toBe("a=1\n");
    });
  });

  it("the other discarded: the one behind hands its own in", async () => {
    await typed("mine\n");
    await flushUnsaved();
    await typed("theirs\n", B);
    await flushUnsaved();
    await discardDraft(KEY);
    await flushUnsaved();
    expect(held()).toBe("theirs\n");
    expect(edit(OTHER)?.behind).toBe(false);
  });
});

describe("a window that goes and comes back", () => {
  it("a reload: the tab opens on the text, dirty, as it was left", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    reloadWindow();
    await resumeEdit(KEY, A, view());
    expect(edit()).toMatchObject({ dirty: true, seed: "a=2\n", conflict: null });
    // And it saves over the version it was typed over.
    api.write.mockResolvedValue(written());
    await expect(saveFile(KEY)).resolves.toBe("saved");
    expect(api.write.mock.lastCall?.[3]).toMatchObject({ etag: "4:100" });
  });

  it("a reload after the file moved on: the conflict band, not a clean tab", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    reloadWindow();
    await resumeEdit(KEY, A, view({ size: 9, modifiedAtMs: 300, text: "newer\n" }));
    expect(edit()).toMatchObject({ dirty: true, seed: "a=2\n", conflict: "changed" });
  });

  it("a reload after the file went: Deleted on disk", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    reloadWindow();
    await resumeEdit(KEY, A, gone());
    expect(edit()).toMatchObject({ dirty: true, seed: "a=2\n", conflict: "deleted" });
  });

  it("a reload in the middle of a hand-in: what got there is what comes back", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    type("a=22\n");
    // The window goes before the next hand-in leaves.
    reloadWindow();
    await resumeEdit(KEY, A, view());
    expect(edit()?.seed).toBe("a=2\n");
  });

  it("a new file's text comes back as a new file", async () => {
    const key = fileEditKey(A.panelKey, A.tabId);
    await startEdit(key, A, gone(), { create: true });
    const s = edit();
    noteEditor(key, { focus: vi.fn(), caret: () => null, select: vi.fn(), focusInPlace: vi.fn() });
    lib.drafts.set(s?.stateKey ?? "", "new\n");
    noteDraft(key, "new\n");
    await flushUnsaved();
    reloadWindow();
    await resumeEdit(KEY, A, gone());
    expect(edit()).toMatchObject({ creating: true, dirty: true, conflict: null, seed: "new\n" });
  });

  it("the library let the draft go: it comes back from the daemon", async () => {
    await typed("a=2\n");
    await flushUnsaved();
    const stateKey = edit()?.stateKey ?? "";
    lib.drafts.clear();
    editorOpening(KEY, stateKey);
    expect(edit()).toMatchObject({ dirty: true, seed: "a=2\n", failure: null, revision: 1 });
  });
});

describe("the daemon", () => {
  const ok = (pid: number) => {
    useHealthStore.setState({ status: "ok", health: { pid, version: "1", uptimeSeconds: 1 }, error: null });
  };

  it("restarted under a living window: every text is handed in again, over the version it was typed over", async () => {
    ok(10);
    const stop = startUnsavedSync();
    try {
      await typed("a=2\n");
      await flushUnsaved();
      // A new daemon holds nothing.
      fakeUnsaved.reset();
      ok(11);
      await vi.waitFor(() => {
        expect(held()).toBe("a=2\n");
      });
      expect(fakeUnsaved.get(ENV)?.base).toBe("4:100");
      expect(edit()?.dirty).toBe(true);
    } finally {
      stop();
    }
  });

  // What a quit or a reload of the window asks about (stores/quitFirst.ts).
  it("a File tab's text is the window's alone from the keystroke until the daemon took it, and while the daemon is away", async () => {
    ok(10);
    const mine = [{ tabId: tab.id, path: ENV }];
    await typed("a=2\n");
    expect(windowOnlyTexts()).toEqual(mine);
    await flushUnsaved();
    expect(held()).toBe("a=2\n");
    expect(windowOnlyTexts()).toEqual([]);
    type("a=22\n");
    expect(windowOnlyTexts()).toEqual(mine);
    await flushUnsaved();
    expect(windowOnlyTexts()).toEqual([]);
    useHealthStore.setState({ status: "error", error: "down" });
    expect(windowOnlyTexts()).toEqual(mine);
  });

  it("a plugin's view of the file hands in and drops: the window's dot and questions follow", async () => {
    const shown = () => useFileEditStore.getState().held[ENV];
    fakeUnsaved.edit(ENV, ENV, "a=2\n", versionEtag(view()));
    heldChanged();
    // Asked again while the first read runs: one more read, for what came meanwhile.
    heldChanged();
    await vi.waitFor(() => {
      expect(shown()).toBe(ENV);
    });
    fakeUnsaved.discard(ENV, "");
    heldChanged();
    await vi.waitFor(() => {
      expect(shown()).toBeUndefined();
    });
  });

  describe("what a File tab's page typed, as the window passed it on", () => {
    const PAGE = "tab-page";
    const OTHER_PAGE = "tab-other-page";
    /** The page in `tab`, whose File tab the window gave ENV, hands in `text` over `etag` of `path`, and what came of it. */
    const pageHandsIn = (text: string, etag: string, result: { ok: boolean; code?: string; data?: unknown }, { tab = PAGE, path = ENV, base = "", file = ENV } = {}) => {
      const args = { path, ...(base && { base }), text, etag };
      keepPageText(tab, file, args);
      pageTextAnswered(tab, "file.edit", args, result);
      return args;
    };
    const lost = { ok: false, code: "unavailable" };
    /** The daemon took it: it holds it now, and said so. */
    const takes = (text: string, etag: string, { tab = PAGE, path = ENV, base = "", file = ENV } = {}) => {
      const t = fakeUnsaved.edit(ENV, path, text, etag);
      if (typeof t === "string") throw new Error(t);
      pageHandsIn(text, etag, { ok: true, data: { path: ENV, etag: t.etag } }, { tab, path, base, file });
      return t.etag;
    };
    /** A new daemon, which holds nothing, and lets the window wait for what it hands in again. */
    const restart = async (pid: number) => {
      fakeUnsaved.reset();
      ok(pid);
      await vi.waitFor(() => { expect(useHealthStore.getState().health?.pid).toBe(pid); });
      await heldFollowed();
      await new Promise((r) => setTimeout(r, 0));
    };
    const pageTextsIn = () => handedIn.filter((h) => h.path === ENV).map((h) => h.text);
    afterEach(() => { for (const tab of [PAGE, OTHER_PAGE]) forgetPageTexts({ tabId: tab }); });

    it("that the daemon did not take, or lost in a restart, goes in again when it is back, over the version it was typed over", async () => {
      ok(10);
      const stop = startUnsavedSync();
      try {
        takes("a=11\n", "4:100");
        // Typed while the daemon was gone: no answer.
        pageHandsIn("a=2\n", "4:100", lost);
        await restart(11);
        await vi.waitFor(() => { expect(held()).toBe("a=2\n"); });
        expect(fakeUnsaved.get(ENV)?.base).toBe("4:100");
        // Held, then lost with the daemon: in again, once.
        await restart(12);
        await vi.waitFor(() => { expect(held()).toBe("a=2\n"); });
        expect(pageTextsIn()).toEqual(["a=2\n", "a=2\n"]);
      } finally {
        stop();
      }
    });

    it("goes once saved, dropped or typed back to the file's, or let go of with its page", async () => {
      ok(10);
      const stop = startUnsavedSync();
      try {
        for (const [i, end] of [
          () => { pageTextAnswered(PAGE, "file.write", { path: ENV }, { ok: true, data: { path: ENV, etag: "5:200" } }); },
          () => { pageTextAnswered(PAGE, "file.discard", { path: ENV }, { ok: true, data: { discarded: true } }); },
          () => { pageHandsIn("a=1\n", "4:100", { ok: true, data: { path: ENV, etag: "4:100" } }); },
          () => { forgetPageTexts({ path: ENV }); },
          () => { forgetPageTexts({ tabId: PAGE }); },
        ].entries()) {
          takes("a=11\n", "4:100");
          pageHandsIn("a=2\n", "4:100", lost);
          end();
          await restart(11 + i);
          await pageTextFirst(PAGE, { path: ENV });
          expect(held()).toBeUndefined();
        }
        expect(handedIn).toEqual([]);
      } finally {
        stop();
      }
    });

    it("a newer text there is the file's now: nothing goes over it, and the page's goes", async () => {
      ok(10);
      const stop = startUnsavedSync();
      try {
        takes("a=11\n", "4:100");
        pageHandsIn("a=2\n", "4:100", lost);
        // Another tab's, typed meanwhile into the new daemon.
        fakeUnsaved.reset();
        fakeUnsaved.edit(ENV, ENV, "a=3\n", "4:100");
        ok(11);
        await pageTextFirst(PAGE, { path: ENV });
        expect(held()).toBe("a=3\n");
        await restart(12);
        await pageTextFirst(PAGE, { path: ENV });
        expect(held()).toBeUndefined();
      } finally {
        stop();
      }
    });

    it("is the window's alone while no daemon it reaches holds it, until it is in again", async () => {
      ok(10);
      const refresh = useHealthStore.getState().refresh;
      useHealthStore.setState({ refresh: () => Promise.resolve() });
      onTestFinished(() => { useHealthStore.setState({ refresh }); });
      const page = [{ tabId: PAGE, path: ENV }];
      pageHandsIn("a=2\n", "4:100", { ok: true, data: { etag: "4:100~x1" } });
      expect(windowOnlyTexts()).toEqual([]);
      useHealthStore.setState({ status: "error", error: "down" });
      expect(windowOnlyTexts()).toEqual(page);
      // A new daemon, which holds nothing.
      fakeUnsaved.reset();
      ok(11);
      expect(windowOnlyTexts()).toEqual(page);
      await handInPageTexts();
      expect(held()).toBe("a=2\n");
      expect(windowOnlyTexts()).toEqual([]);
    });

    it("before a page reads the file's text: a restart that came between two polls is looked for, and the text goes in first", async () => {
      ok(10);
      const refresh = useHealthStore.getState().refresh;
      useHealthStore.setState({ refresh: () => { ok(11); return Promise.resolve(); } });
      onTestFinished(() => { useHealthStore.setState({ refresh }); });
      // Held by the daemon that went.
      takes("a=2\n", "4:100");
      fakeUnsaved.reset();
      await pageTextFirst(PAGE, { path: ENV });
      expect(held()).toBe("a=2\n");
      expect(fakeUnsaved.get(ENV)?.base).toBe("4:100");
    });

    // The window hands it in with its own rights: the daemon's rule that a page touches only its own
    // tab's file (internal/command commands_file_unsaved.go mayHoldText) holds for that too.
    it("is only the tab's own file's, and goes in again only for a page that a daemon let hand it in", async () => {
      ok(10);
      const stop = startUnsavedSync();
      try {
        // Another file than the tab's: kept for nothing, also when the daemon refused it.
        pageHandsIn("x=1\n", "4:100", { ok: false, code: "invalid" }, { path: "/w/other" });
        // Refused to pages: kept until the daemon said no, and never after.
        pageHandsIn("a=2\n", "4:100", { ok: false, code: "failed" });
        await pageTextFirst(PAGE, { path: "/w/other" });
        await pageTextFirst(PAGE, { path: ENV });
        await restart(11);
        // Never taken from this page: what it typed while the daemon was away is the page's to hand in.
        pageHandsIn("a=3\n", "4:100", lost, { tab: OTHER_PAGE });
        await pageTextFirst(OTHER_PAGE, { path: ENV });
        await restart(12);
        expect(handedIn).toEqual([]);
        expect(fakeUnsaved.get("/w/other")).toBeUndefined();
        expect(held()).toBeUndefined();
      } finally {
        stop();
      }
    });

    it("of a page that may hand its file in, keeps nothing that it named of another file", async () => {
      ok(10);
      const stop = startUnsavedSync();
      try {
        takes("a=2\n", "4:100");
        // Its call about another file got no answer, as the daemon went.
        pageHandsIn("other\n", "4:100", lost, { path: "/w/other" });
        await restart(11);
        await vi.waitFor(() => { expect(held()).toBe("a=2\n"); });
        expect(handedIn.map((h) => h.text)).toEqual(["a=2\n"]);
      } finally {
        stop();
      }
    });

    describe("saved or dropped elsewhere, or replaced from another tab: the daemon that took it says so, and it does not come back", () => {
      it.each([
        ["saved or dropped in another window", () => { fakeUnsaved.discard(ENV, ""); }],
        ["replaced from another window", () => { fakeUnsaved.edit(ENV, ENV, "a=3\n", fakeUnsaved.get(ENV)?.etag ?? ""); }],
      ])("%s, read on a page's word that the file holds no text, or the next look", async (_, elsewhere) => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          takes("a=2\n", "4:100");
          elsewhere();
          pageFileUnheld(PAGE);
          heldChanged();
          await heldFollowed();
          await restart(11);
          await pageTextFirst(PAGE, { path: ENV });
          expect(pageTextsIn()).toEqual([]);
        } finally {
          stop();
        }
      });

      it("but a look asked before the daemon took it says nothing of it", async () => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          await heldFollowed();
          heldChanged();
          // Taken while that list was on its way: it was read before.
          takes("a=2\n", "4:100");
          await heldFollowed();
          await restart(11);
          await vi.waitFor(() => { expect(held()).toBe("a=2\n"); });
        } finally {
          stop();
        }
      });

      it("saved in the window's own editor, as after a switch of the tab to it", async () => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          takes("a=2\n", "4:100");
          // The tab's own editor opens on the daemon's text, and saves it.
          await resumeEdit(KEY, A, view());
          expect(edit()).toMatchObject({ dirty: true, seed: "a=2\n" });
          api.write.mockResolvedValue(written());
          await expect(saveFile(KEY)).resolves.toBe("saved");
          handedIn.length = 0;
          await restart(11);
          await pageTextFirst(PAGE, { path: ENV });
          expect(pageTextsIn()).not.toContain("a=2\n");
        } finally {
          stop();
        }
      });

      it.each([
        ["a path relative to its base", { file: ENV, path: ".env", base: "/w" }],
        ["a link to it", { file: "/w/link", path: "/w/link", base: "" }],
      ])("named as the daemon named it, of a page that named %s", async (_, named) => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          takes("a=2\n", "4:100", named);
          // A save or drop names the file where its links lead.
          forgetPageTexts({ path: ENV });
          await restart(11);
          await pageTextFirst(PAGE, { path: named.path, base: named.base });
          expect(handedIn).toEqual([]);
        } finally {
          stop();
        }
      });
    });

    // Two tabs of the file: what the one that is behind typed does not get in before the text that
    // the daemon held.
    describe("of two tabs of the file", () => {
      it("the one behind keeps nothing that the daemon refused", async () => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          const first = takes("a=0\n", "4:100", { tab: OTHER_PAGE });
          takes("a=2\n", first);
          // Typed over its own, which is not held any more.
          pageHandsIn("a=1 behind\n", first, { ok: false, code: "changed" }, { tab: OTHER_PAGE });
          // The other tab's text went meanwhile.
          forgetPageTexts({ tabId: PAGE });
          await restart(11);
          expect(pageTextsIn()).toEqual([]);
        } finally {
          stop();
        }
      });

      it("a text that a daemon held goes in before one that none took", async () => {
        ok(10);
        const stop = startUnsavedSync();
        try {
          takes("a=0\n", "4:100", { tab: OTHER_PAGE });
          fakeUnsaved.reset();
          takes("a=2\n", "4:100");
          // Typed in the other tab while the daemon was away.
          pageHandsIn("a=1 other\n", "4:100", lost, { tab: OTHER_PAGE });
          await restart(11);
          await vi.waitFor(() => { expect(held()).toBe("a=2\n"); });
          expect(pageTextsIn()).toEqual(["a=2\n"]);
        } finally {
          stop();
        }
      });
    });
  });

  it("unreachable (the Mac slept): nothing shown, and it goes once the daemon answers", async () => {
    useHealthStore.setState({ status: "error", health: null, error: "down" });
    const stop = startUnsavedSync();
    try {
      fakeDaemon.down = true;
      await typed("a=2\n");
      await flushUnsaved();
      expect(edit()?.failure).toBeNull();
      fakeDaemon.down = false;
      ok(10);
      await vi.waitFor(() => {
        expect(held()).toBe("a=2\n");
      });
    } finally {
      stop();
    }
  });

  describe("an answer lost on the way back, the text taken", () => {
    /** The daemon takes "a=2\n", and its answer does not come. */
    const lost = async () => {
      fakeDaemon.lose = 1;
      await typed("a=2\n");
      await flushUnsaved();
      expect(held()).toBe("a=2\n");
    };

    it("the next hand-in goes on from the text the daemon took", async () => {
      await lost();
      type("a=22\n");
      await flushUnsaved();
      expect(held()).toBe("a=22\n");
      expect(edit()).toMatchObject({ behind: false, failure: null });
    });

    it("the same text again: taken up, not handed in twice", async () => {
      await lost();
      const stop = startUnsavedSync();
      try {
        ok(10);
        await vi.waitFor(() => {
          expect(handedIn).toHaveLength(1);
        });
        await flushUnsaved();
        expect(edit()?.behind).toBe(false);
        type("a=22\n");
        await flushUnsaved();
        expect(held()).toBe("a=22\n");
      } finally {
        stop();
      }
    });

    it("a save saves it", async () => {
      await lost();
      api.write.mockResolvedValue(written());
      await expect(saveFile(KEY)).resolves.toBe("saved");
      expect(api.write.mock.lastCall?.[2]).toBe("a=2\n");
      expect(held()).toBeUndefined();
    });

    it("typed back to the file: the daemon's copy goes", async () => {
      await lost();
      type("a=1\n");
      await flushUnsaved();
      expect(held()).toBeUndefined();
      expect(useFileEditStore.getState().held[ENV]).toBeUndefined();
    });

    it("another tab's text since is still another's: behind", async () => {
      await lost();
      await typed("theirs\n", B);
      await flushUnsaved();
      await keepOwnText(OTHER);
      await flushUnsaved();
      expect(held()).toBe("theirs\n");
      type("a=22\n");
      await flushUnsaved();
      expect(edit()?.behind).toBe(true);
      expect(held()).toBe("theirs\n");
    });
  });

  it("answering late: a save waits for the hand-in before it, and what was typed after goes after it", async () => {
    await typed("a=2\n");
    let release: (w: FileWriteView) => void = () => undefined;
    api.write.mockReturnValue(
      new Promise<FileWriteView>((resolve) => {
        release = resolve;
      }),
    );
    const saving = saveFile(KEY);
    type("a=22\n");
    const later = flushUnsaved();
    await vi.waitFor(() => {
      expect(api.write).toHaveBeenCalledTimes(1);
    });
    expect(api.write.mock.lastCall?.[2]).toBe("a=2\n");
    release(written());
    await saving;
    await later;
    // The later text is held over what the save wrote.
    expect(fakeUnsaved.get(ENV)).toMatchObject({ text: "a=22\n", base: "5:200" });
    expect(edit()?.dirty).toBe(true);
  });
});
