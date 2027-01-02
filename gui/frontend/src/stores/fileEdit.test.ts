/**
 * What the window knows of the unsaved text that the daemon holds (stores/fileEdit.ts,
 * api/unsaved.ts), against a fake daemon with the mock's own store (test/fakeUnsaved.ts): which
 * files it holds, and the text a File tab's page typed, as the window passed it on.
 */
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileReadView } from "@/api/files";
import { applyLayoutOp } from "@/api/layout";
import { findTab, makeTab, openTab, tabPlace } from "@/shell/host";
import { fileTab } from "@/surfaces/fileTarget";
import { fakeLayoutState, layoutSettled, resetFakeLayout } from "@/test/fakeLayout";
import { fakeUnsaved, handedIn, resetFakeUnsaved, versionEtag } from "@/test/fakeUnsaved";
import { canSaveFile, forgetPageTexts, handInPageTexts, heldChanged, heldFollowed, keepPageText, pageFileUnheld, pageTextAnswered, pageTextFirst, startUnsavedSync, useFileEditStore, windowOnlyTexts } from "./fileEdit";
import { presentFileSave } from "./fileRequest";
import { useHealthStore } from "./health";
import { useLayoutStore } from "./layout";
import { bindPageSave, pageSaveOf } from "./pageOnSave";
import { useUiStore } from "./ui";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), () => Promise.reject(new Error("no write here"))));

const ENV = "/w/.env";
const view = (over: Partial<FileReadView> = {}): FileReadView => {
  const v = { path: ENV, realPath: ENV, mode: 0o600, size: 4, truncated: false, binary: false, mime: "text/plain", modifiedAtMs: 100, notFound: false, isDir: false, outsideHome: false, text: "a=1\n", lossless: true, image: null, pdf: null, ...over };
  return { ...v, etag: over.etag ?? versionEtag(v) };
};
const held = () => fakeUnsaved.get(ENV)?.text;

// Thread s-1's File tabs (the "spaces" seed: s-1 in the current space, s-3 in another).
const tab = fileTab({ project: "", base: "/w", path: ".env" });
const tabY = fileTab({ project: "", base: "/w", path: "b.txt" });
const PANEL = "thread:s-1";

/** The layout id of the open tab showing `path`. */
const layoutId = (path: string): string => Object.values(useLayoutStore.getState().tabs).find((t) => t.params.path === path)?.id ?? "";

/** Opens `t` among `target`'s tabs (if it is not open there) and waits for the layout. */
async function opened(target: string, t: typeof tab): Promise<void> {
  if (!findTab(target, t.id)) openTab(target, t);
  await layoutSettled();
}

beforeEach(async () => {
  await resetFakeLayout("spaces");
  resetFakeUnsaved();
});

afterEach(() => {
  vi.useRealTimers();
  useFileEditStore.setState({ held: {} });
});

describe("cmd+S (file.write)", () => {
  const select = () => {
    useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  };

  it("with no page in front that saves is handled and does nothing", async () => {
    select();
    await opened(PANEL, tab);
    expect(presentFileSave()).toBe(true);
    expect(canSaveFile()).toBe(false);
  });

  it("goes to the page in front that saves for itself, not one behind another tab", async () => {
    select();
    await opened(PANEL, tab);
    const save = vi.fn();
    // The page has the tab's layout id; the place, a File tab's path.
    const unbind = bindPageSave(layoutId(ENV), save);
    expect(canSaveFile()).toBe(true);
    presentFileSave();
    expect(save).toHaveBeenCalledTimes(1);
    await opened(PANEL, makeTab("pullrequest", "#1", { slug: "o/r", number: "1" }));
    expect(tabPlace(PANEL).groups[0]?.active?.kind).toBe("pullrequest");
    expect(canSaveFile()).toBe(false);
    presentFileSave();
    expect(save).toHaveBeenCalledTimes(1);
    unbind();
    expect(pageSaveOf(layoutId(ENV))).toBeUndefined();
  });

  it("of two panes' pages, the focused pane's", async () => {
    select();
    await opened(PANEL, tab);
    await opened(PANEL, tabY);
    const y = layoutId("/w/b.txt");
    const pane = Object.values(useLayoutStore.getState().panes).find((p) => p.tabIds.includes(y))?.id ?? "";
    await applyLayoutOp({ op: "move_tab", tab: y, pane, edge: "bottom" });
    await applyLayoutOp({ op: "focus_tab", tab: y });
    await layoutSettled();
    const env = vi.fn();
    const b = vi.fn();
    const unbind = [bindPageSave(layoutId(ENV), env), bindPageSave(y, b)];
    presentFileSave();
    expect(b).toHaveBeenCalledTimes(1);
    expect(env).not.toHaveBeenCalled();
    for (const u of unbind) u();
  });
});

describe("the daemon", () => {
  const ok = (pid: number) => {
    useHealthStore.setState({ status: "ok", health: { pid, version: "1", uptimeSeconds: 1 }, error: null });
  };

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

    // A refusal that is the same each time (not-applicable, internal/refuse) ends the hand-ins, not the text.
    it("refused as it would be each time: never in again by itself, and the window's alone, which a quit asks about", async () => {
      ok(10);
      const refresh = useHealthStore.getState().refresh;
      useHealthStore.setState({ refresh: () => Promise.resolve() });
      onTestFinished(() => { useHealthStore.setState({ refresh }); });
      const stop = startUnsavedSync();
      try {
        const page = [{ tabId: PAGE, path: ENV }];
        takes("a=2\n", "4:100");
        pageHandsIn("a=3\n", fakeUnsaved.get(ENV)?.etag ?? "", { ok: false, code: "not-applicable" });
        expect(windowOnlyTexts()).toEqual(page);
        await restart(11);
        await pageTextFirst(PAGE, { path: ENV });
        await handInPageTexts();
        expect(handedIn).toEqual([]);
        expect(windowOnlyTexts()).toEqual(page);
        // The page's next hand-in that the daemon takes is the daemon's again.
        takes("a=4\n", "4:100");
        expect(windowOnlyTexts()).toEqual([]);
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

});

describe("where a page's text is not", () => {
  it("is in nothing persisted: not localStorage, not the layout", async () => {
    localStorage.clear();
    await opened(PANEL, tab);
    const args = { path: ENV, text: "SECRET=hunter2\n", etag: "4:100" };
    keepPageText("tab-page", ENV, args);
    const t = fakeUnsaved.edit(ENV, ENV, args.text, args.etag);
    if (typeof t === "string") throw new Error(t);
    pageTextAnswered("tab-page", "file.edit", args, { ok: true, data: { path: ENV, etag: t.etag } });
    try {
      expect(useFileEditStore.getState().held[ENV]).toBe(ENV);
      const stored = Array.from({ length: localStorage.length }, (_, i) => localStorage.getItem(localStorage.key(i) ?? ""));
      expect(stored.join("")).not.toContain("hunter2");
      expect(JSON.stringify(fakeLayoutState())).not.toContain("hunter2");
      expect(JSON.stringify(useFileEditStore.getState())).not.toContain("hunter2");
    } finally {
      forgetPageTexts({ tabId: "tab-page" });
    }
  });
});
