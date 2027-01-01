import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileReadView } from "@/api/files";
import type { FileWriteView } from "@/test/fakeUnsaved";
import type { ThreadView } from "@/api/threads";
import { fileOfTab, fileTab } from "@/surfaces/fileTarget";
import { applyLayoutOp } from "@/api/layout";
import { answerButton, answerConfirm, useConfirmStore } from "./confirm";
import { useFileEditStore } from "./fileEdit";
import { openFileInPanel } from "./filePanel";
import { confirmCloseFile } from "./fileRequest";
import { findTab, shownTab, tabPlace, type Tab } from "@/shell/host";
import { fakeLayoutState, layoutSettled, resetFakeLayout, threadSeed } from "@/test/fakeLayout";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { fakeDaemon, fakeUnsaved, resetFakeUnsaved, versionEtag } from "@/test/fakeUnsaved";
import { useLayoutStore } from "./layout";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));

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
const written = (over: Partial<FileWriteView> = {}): FileWriteView => ({ path: ENV, size: SECRET.length, modifiedAtMs: 200, conflict: false, notFound: false, ...over });

const target = { project: "repo", base: "/w", path: ENV, edit: true, ask: ASK };
const tabId = fileTab(target).id;
/** The request's File tab once the layout has every update sent so far. */
const tab = async (): Promise<Tab> => {
  await layoutSettled();
  const t = findTab(PANEL, tabId);
  if (!t) throw new Error("no tab");
  return t;
};

const sentArgs = (): unknown[] => api.send.mock.calls.map((c) => c[0] as unknown);

beforeEach(async () => {
  await resetFakeLayout(threadSeed("s-1"));
  calls.length = 0;
  api.write.mockReset();
  api.read.mockReset();
  api.send.mockReset();
  notes.mockReset();
  resetFakeUnsaved();
  api.send.mockResolvedValue({ ok: true });
  useFileEditStore.setState({ held: {} });
  useThreadsStore.setState({ byId: { "s-1": { id: "s-1", name: "Set up billing", projectId: "repo", worktreePath: "/w", workspaceId: "", pendingWorktreePath: "", state: "connected", linkedPullRequests: [], agentRuns: [] } as unknown as ThreadView }, order: ["s-1"] });
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
});

// A tab's params update still on its way would land on the next test's layout.
afterEach(async () => {
  await layoutSettled();
});

describe("a request's tab", () => {
  it("a repeat request shows the new note, at its line", async () => {
    openFileInPanel(PANEL, target);
    await layoutSettled();
    openFileInPanel(PANEL, { ...target, ask: { ...ASK, id: "ask-2", note: "Line 3 too" }, line: 3 });
    await layoutSettled();
    expect((await tab()).params.note).toBe("Line 3 too");
    expect((await tab()).params.line).toBe("3");
    expect(shownTab(tabPlace(PANEL))?.id).toBe(tabId);
  });

  it("opening the file another way keeps the request", async () => {
    openFileInPanel(PANEL, target);
    await layoutSettled();
    openFileInPanel(PANEL, { project: "repo", base: "/w", path: ENV, line: 7 });
    expect((await tab()).params).toMatchObject({ asker: "s-1", note: ASK.note, edit: "1", line: "7" });
  });
});

describe("a tab whose file's text only the daemon holds", () => {
  // The tab's page typed it, and the daemon holds it.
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
    expect(question()?.options).toMatchObject({ title: "Save changes to .env?", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save", label: "Save" }], cancelLabel: "Keep editing", position: "center" });
    answerConfirm(false);
    await expect(closing).resolves.toBe(false);
    expect(api.read).not.toHaveBeenCalled();
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });

  it("Save writes what the daemon holds; with a request, Save and tell tells", async () => {
    api.write.mockResolvedValue(written());
    const closing = confirmCloseFile(PANEL, await held({ edit: true, ask: ASK }));
    expect(question()?.options.buttons.at(-1)?.label).toBe("Save and tell thread");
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
    answerButton("discard");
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
    answerButton("discard");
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
    answerButton("discard");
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

  it.each([
    ["a thread that went", "thread Sess\u202eion" + "x".repeat(400) + " (s-1) was removed", "thread Session"],
    ["a send that failed", "thread s-1 not found", "not found"],
  ])("Save and tell, %s: the save stands, the tab goes, and a toast says the thread was not told", async (_, why, says) => {
    api.write.mockResolvedValue(written());
    api.send.mockRejectedValue(new Error(why));
    const closing = confirmCloseFile(PANEL, await held({ edit: true, ask: ASK }));
    answerConfirm(true);
    await expect(closing).resolves.toBe(true);
    expect(fakeUnsaved.has(ENV)).toBe(false);
    const note = notes.mock.lastCall?.[0] as { level: string; title: string; description: string };
    expect(note).toMatchObject({ level: "warning", title: "Saved .env" });
    expect(note.description).toContain('Thread "Set up billing" was not told');
    expect(note.description).toContain(says);
    expect(note.description).not.toContain("\u202e");
    expect(note.description.length).toBeLessThan(280);
  });

  it("a request as the daemon writes it (file.open --edit): Save and tell answers its asker, and nothing of it is left for a reload to find", async () => {
    useThreadsStore.setState((st) => ({ byId: { ...st.byId, "s-2": { ...st.byId["s-1"], id: "s-2", name: "Lead" } as ThreadView }, order: ["s-1", "s-2"] }));
    // The daemon's open_surface: the tab linked to the thread, the request whole in its params
    // (internal/command fileAskParams), the asker another thread than the tab's.
    await applyLayoutOp({
      op: "open_surface",
      tab: { kind: "file", thread: "s-1", params: { path: ENV, project: "repo", base: "/w", edit: "1", asker: "s-2", askId: "d4e5f6a1b2c3", note: "Put the key on line 2" } },
      focus: true,
    });
    await layoutSettled();
    fakeUnsaved.edit(ENV, ENV, SECRET, versionEtag(view()));
    useFileEditStore.setState({ held: { [ENV]: ENV } });
    const t = await tab();
    expect(fileOfTab(t)).toMatchObject({ edit: true, ask: { id: "d4e5f6a1b2c3", thread: "s-2", note: "Put the key on line 2" } });
    api.write.mockResolvedValue(written());
    const closing = confirmCloseFile(PANEL, t);
    answerConfirm(true);
    await expect(closing).resolves.toBe(true);
    expect(sentArgs()).toEqual([{ thread: "s-2", ask: "d4e5f6a1b2c3" }]);
    // The request is over: every param the daemon wrote for it goes, focus with them.
    const after = (await tab()).params;
    for (const k of ["edit", "asker", "askId", "note", "focus"]) expect(after[k]).toBeUndefined();
    expect(after.path).toBe(ENV);
    const stored = JSON.stringify(fakeLayoutState());
    expect(stored).not.toContain("Put the key on line 2");
    expect(stored).not.toContain('"asker"');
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
    answerButton("discard");
    await expect(discarding).resolves.toBe(true);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    fakeDaemon.down = false;
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.get(ENV)?.text).toBe(SECRET);
  });
});
