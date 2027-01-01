/**
 * What a log out asks about when the list of what the daemon holds fails or comes late
 * (stores/quitFirst.ts beforeEnd, stores/fileEdit.ts), with the window's real store of it against
 * a fake daemon (test/fakeUnsaved.ts): a text handed in a moment ago is never taken for nothing
 * held, by the host or by the question.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileReadView } from "@/api/files";
import type { QuitEnds } from "@/api/app";
import { resetFakeLayout } from "@/test/fakeLayout";
import { fakeUnsaved, resetFakeUnsaved, versionEtag } from "@/test/fakeUnsaved";
import { answerConfirm, useConfirmStore } from "./confirm";
import { forgetPageTexts, heldChanged, heldFollowed, keepPageText, pageTextAnswered, useFileEditStore } from "./fileEdit";
import { useHealthStore } from "./health";
import { beforeEnd, startQuitFirst } from "./quitFirst";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

vi.mock("@/shell/composerDrafts", async (orig) => ({
  ...(await orig<typeof import("@/shell/composerDrafts")>()),
  draftsUnwritten: () => false,
  onDraftsUnwritten: () => () => {},
  saveComposerDrafts: () => Promise.resolve(),
}));

// The list of what the daemon holds: answered, failing, or held back with what was held when it
// was asked: until the test lets it in (`held`), or until the test ends (`late`).
const list = vi.hoisted(() => ({ mode: "ok" as "ok" | "fail" | "late" | "hold", held: [] as (() => void)[], late: [] as (() => void)[] }));
vi.mock("@/api/unsaved", async (orig) => {
  const fake = (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), () => Promise.reject(new Error("no write here")));
  return {
    ...fake,
    listUnsaved: (...a: Parameters<typeof fake.listUnsaved>) => {
      if (list.mode === "fail") return Promise.reject(new TypeError("Load failed"));
      const asked = fake.listUnsaved(...a);
      if (list.mode === "ok") return asked;
      return new Promise<Awaited<typeof asked>>((resolve) => (list.mode === "hold" ? list.held : list.late).push(() => { resolve(asked); }));
    },
  };
});

// The host: each word the window told it, and the window's question before a quit.
const host = vi.hoisted(() => ({
  words: [] as { own: boolean; held: boolean }[],
  quit: null as ((asks: boolean, ends: QuitEnds) => Promise<boolean>) | null,
}));
vi.mock("@/api/app", async (orig) => ({
  ...(await orig<typeof import("@/api/app")>()),
  setQuitAsks: (own: boolean, held: boolean) => {
    host.words.push({ own, held });
    return Promise.resolve();
  },
  quitFront: () => Promise.resolve(true),
  onQuit: (fn: (asks: boolean, ends: QuitEnds) => Promise<boolean>) => {
    host.quit = fn;
    return () => {
      host.quit = null;
    };
  },
}));

const ENV = "/w/.env";
const view = (): FileReadView => {
  const v = { path: ENV, realPath: ENV, mode: 0o600, size: 4, truncated: false, binary: false, mime: "text/plain", modifiedAtMs: 100, notFound: false, isDir: false, outsideHome: false, text: "a=1\n", lossless: true, image: null, pdf: null };
  return { ...v, etag: versionEtag(v) };
};
const PAGE = "tab-page";

/** A page's view of the file hands its text in and the daemon takes it, as PluginPageBody passes it on. */
function pageHandsIn(): Promise<void> {
  const args = { path: ENV, text: "a=2\n", etag: versionEtag(view()) };
  keepPageText(PAGE, ENV, args);
  const t = fakeUnsaved.edit(ENV, ENV, args.text, args.etag);
  if (typeof t === "string") throw new Error(t);
  const result = { ok: true, data: { path: ENV, etag: t.etag } };
  heldChanged();
  pageTextAnswered(PAGE, "file.edit", args, result);
  return Promise.resolve();
}

/** Until what was told and asked meanwhile has landed. */
const settle = () => new Promise((done) => setTimeout(done, 0));

/** The window's answer to a log out, answering its question with Cancel: the question's message, or null for none. */
async function logOutAsks(): Promise<string | null> {
  const seen: { message: string | null } = { message: null };
  const unsub = useConfirmStore.subscribe((s) => {
    if (!s.pending || seen.message !== null) return;
    seen.message = s.pending.options.text ?? null;
    queueMicrotask(() => {
      answerConfirm(false);
    });
  });
  try {
    const goes = await beforeEnd("logout", () => Promise.resolve(true));
    expect(goes).toBe(seen.message === null);
    return seen.message;
  } finally {
    unsub();
  }
}

let stop = () => {};

beforeEach(async () => {
  await resetFakeLayout("spaces");
  resetFakeUnsaved();
  useHealthStore.setState({ status: "ok", health: { pid: 10, version: "1", uptimeSeconds: 1 }, error: null });
  useFileEditStore.setState({ held: {} });
  list.mode = "ok";
  host.words = [];
  stop = startQuitFirst();
});

afterEach(async () => {
  stop();
  list.mode = "ok";
  for (const answer of [...list.held.splice(0), ...list.late.splice(0)]) answer();
  await heldFollowed();
  forgetPageTexts({ tabId: PAGE });
  useFileEditStore.setState({ held: {} });
  useConfirmStore.setState({ pending: null });
});

describe("a text that a page's view of the file handed in a moment ago", () => {
  it.each([
    { name: "that fails", before: false, after: "fail" as const },
    { name: "that comes late", before: false, after: "late" as const },
    { name: "asked before the hand-in that comes after it, then one that fails", before: true, after: "fail" as const },
  ])("and a list of what the daemon holds $name: the host holds a log out, which asks about the text", async ({ before, after }) => {
    if (before) {
      list.mode = "hold";
      heldChanged();
    }
    list.mode = after;
    await pageHandsIn();
    for (const answer of list.held.splice(0)) answer();
    await settle();
    expect(host.words.at(-1)).toEqual({ own: false, held: true });
    expect(await logOutAsks()).toContain(ENV);
  });
});

describe("what the daemon holds, unread", () => {
  it("a list that fails is not taken for nothing held: the host holds a log out, which says it could not read it", async () => {
    list.mode = "fail";
    heldChanged();
    await heldFollowed();
    await settle();
    expect(host.words.at(-1)).toEqual({ own: false, held: true });
    expect(await logOutAsks()).toMatch(/could not/);
  });

  it("a list read since says nothing is held: the log out goes at once", async () => {
    list.mode = "fail";
    heldChanged();
    await heldFollowed();
    list.mode = "ok";
    heldChanged();
    await heldFollowed();
    await settle();
    expect(host.words.at(-1)).toEqual({ own: false, held: false });
    expect(await logOutAsks()).toBeNull();
  });
});
