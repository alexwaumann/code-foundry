import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

// The draft verbs as the shell runs them (shell/commands.ts runLayoutCommand).
const runs: { name: string; args: Record<string, string> }[] = [];
const runLayoutCommand = vi.hoisted(() => vi.fn());
vi.mock("./commands", async (orig) => ({ ...(await orig<typeof import("./commands")>()), runLayoutCommand }));

const { CLEAR_MS, LABEL_MS, STORAGE_KEY, composerTextChanged, readStored, readStoredTexts, resetComposerDrafts, startComposerDrafts } = await import("./composerDrafts");
const { clearDraft, getDraft, updateDraft, useComposeStore } = await import("@/stores/compose");
const { useThreadsStore } = await import("@/stores/threads");
const { threadDraftKey } = await import("@/lib/threadDraft");
const { resetLayout, useLayoutStore } = await import("@/stores/layout");

/**
 * A compose tab becoming a draft as the user types (docs/notes/shell-16-sidebar.md): which verb
 * runs when, where the text is, and what is kept across a reload.
 */

const DRAFTS = (list: { id: string; label: string }[]) =>
  layoutOf([space(pane("p-1", [tab("t-c", "compose", "", { key: "compose", params: list[0] ? { draft: list[0].id } : {} })]), "p-1", { drafts: list.map((d) => ({ ...d, params: {} })) })]);

let stop: () => void = () => undefined;

beforeEach(async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  runs.length = 0;
  runLayoutCommand.mockImplementation((name: string, args: Record<string, string>) => {
    runs.push({ name, args });
    return Promise.resolve({ rev: 1, changed: true });
  });
  localStorage.clear();
  resetComposerDrafts();
  useComposeStore.setState({ drafts: {} });
  resetLayout();
  useThreadsStore.setState({ byId: {}, order: [], loaded: false });
  await seedLayout(DRAFTS([]));
});

afterEach(() => {
  stop();
  stop = () => undefined;
  vi.useRealTimers();
  resetLayout();
});

/** The draft id the start chose. */
const started = () => runs.find((r) => r.name === "composer.draft.start")?.args.id ?? "";

describe("a compose tab's draft", () => {
  it("starts on the first text: its own key, the tab and a label; the target's text is not kept", async () => {
    stop = startComposerDrafts();
    updateDraft("web", { text: "Fix the stale badge\nmore later" });
    composerTextChanged("t-c", "", "web");
    await act(() => vi.advanceTimersByTimeAsync(0));
    const id = started();
    expect(id).toMatch(/^d-[a-z2-7]{8}$/);
    expect(runs).toEqual([{ name: "composer.draft.start", args: { tab: "t-c", id, label: "Fix the stale badge" } }]);
    expect(getDraft(`draft:${id}`).text).toBe("Fix the stale badge\nmore later");
    expect(useComposeStore.getState().drafts.web).toBeUndefined();
  });

  it("puts the text back when the daemon refuses the start", async () => {
    runLayoutCommand.mockResolvedValueOnce(null);
    stop = startComposerDrafts();
    updateDraft("web", { text: "hello" });
    composerTextChanged("t-c", "", "web");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(getDraft("web").text).toBe("hello");
    expect(Object.keys(useComposeStore.getState().drafts)).toEqual(["web"]);
  });

  it("relabels once the typing pauses, and only when the label changed", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    for (const text of ["Fix t", "Fix th", "Fix the badge"]) {
      updateDraft("draft:d-1", { text });
      composerTextChanged("t-c", "d-1", "web");
      await act(() => vi.advanceTimersByTimeAsync(LABEL_MS / 5));
    }
    await act(() => vi.advanceTimersByTimeAsync(LABEL_MS));
    expect(runs).toEqual([{ name: "composer.draft.label", args: { draft: "d-1", label: "Fix the badge" } }]);
    // A change past the first line does not change the label.
    updateDraft("draft:d-1", { text: "Fix the badge\nwith more" });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(LABEL_MS * 2));
    expect(runs).toHaveLength(1);
  });

  it("clears an emptied draft after a pause, unless typed into again", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    updateDraft("draft:d-1", { text: "" });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_MS / 2));
    updateDraft("draft:d-1", { text: "F" });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_MS * 2));
    expect(runs.map((r) => r.name)).not.toContain("composer.draft.clear");
    updateDraft("draft:d-1", { text: "  " });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_MS * 2));
    expect(runs.at(-1)).toEqual({ name: "composer.draft.clear", args: { draft: "d-1" } });
    // Its text goes once the layout shows it cleared.
    await act(async () => {
      await seedLayout({ ...DRAFTS([]), rev: 2 });
    });
    expect(useComposeStore.getState().drafts["draft:d-1"]).toBeUndefined();
  });

  it("text typed while the clear is on its way is kept: it starts a new draft on the same tab", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    let answer: (v: unknown) => void = () => undefined;
    runLayoutCommand.mockImplementationOnce((name: string, args: Record<string, string>) => {
      runs.push({ name, args });
      return new Promise((r) => (answer = r));
    });
    updateDraft("draft:d-1", { text: "" });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_MS * 2));
    expect(runs.at(-1)).toEqual({ name: "composer.draft.clear", args: { draft: "d-1" } });
    // Typed again before the clear answered; the layout then shows the tab as the empty composer.
    updateDraft("draft:d-1", { text: "Second thoughts" });
    composerTextChanged("t-c", "d-1", "web");
    await act(async () => {
      await seedLayout({ ...DRAFTS([]), rev: 2 });
    });
    answer({ rev: 2, changed: true });
    await act(() => vi.advanceTimersByTimeAsync(0));
    const id = started();
    expect(id).toMatch(/^d-/);
    expect(runs.at(-1)).toEqual({ name: "composer.draft.start", args: { tab: "t-c", id, label: "Second thoughts" } });
    expect(getDraft(`draft:${id}`).text).toBe("Second thoughts");
  });

  it("the same when the clear answers before the layout shows it", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    updateDraft("draft:d-1", { text: "" });
    composerTextChanged("t-c", "d-1", "web");
    await act(() => vi.advanceTimersByTimeAsync(CLEAR_MS * 2));
    updateDraft("draft:d-1", { text: "Again" });
    await act(async () => {
      await seedLayout({ ...DRAFTS([]), rev: 2 });
    });
    const id = started();
    expect(getDraft(`draft:${id}`).text).toBe("Again");
  });

  it("keeps the drafts' text in storage and puts it back at start", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    updateDraft("draft:d-1", { text: "Fix the badge" });
    updateDraft("web", { text: "not a draft" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStoredTexts()).toEqual({ "d-1": "Fix the badge" });
    stop();
    // A reload: the store starts empty, the text comes back for the draft the layout lists.
    useComposeStore.setState({ drafts: {} });
    stop = startComposerDrafts();
    expect(getDraft("draft:d-1").text).toBe("Fix the badge");
  });

  it("keeps a thread's unsent text in storage and puts it back at start; sending clears it", async () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: null } }, order: ["s-1"], loaded: true } as never);
    stop = startComposerDrafts();
    updateDraft(threadDraftKey("s-1"), { text: "And the tests too" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().threads).toEqual({ "s-1": "And the tests too" });
    stop();
    // A reload: the text comes back in the thread's composer (and the floating one, which shares its key).
    useComposeStore.setState({ drafts: {} });
    stop = startComposerDrafts();
    expect(getDraft(threadDraftKey("s-1")).text).toBe("And the tests too");
    // Sent: the send clears the draft, and storage follows.
    clearDraft(threadDraftKey("s-1"));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().threads).toEqual({});
  });

  it("keeps the bodies of the quotes a kept text names, and puts each back in its draft", async () => {
    const cite = (id: string, text: string) => ({ id, threadId: "s-1", itemId: "i-1", text, comment: "why?", start: 0, end: text.length, prefix: "", suffix: "" });
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: null }, "s-2": { id: "s-2", archivedAtMs: null } }, order: ["s-1", "s-2"], loaded: true } as never);
    stop = startComposerDrafts();
    const kept = cite("c000000000001", "the quoted words");
    // c…2's token was deleted from the text: its body is not stored. s-2's text names s-1's quote (a copied token).
    updateDraft(threadDraftKey("s-1"), { text: `See [Assistant quote](cf-cite://${kept.id}) here`, citations: { [kept.id]: kept, c000000000002: cite("c000000000002", "gone") } });
    updateDraft(threadDraftKey("s-2"), { text: `[Assistant quote](cf-cite://${kept.id})` });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().cites).toEqual({ [kept.id]: kept });
    stop();
    useComposeStore.setState({ drafts: {} });
    stop = startComposerDrafts();
    expect(getDraft(threadDraftKey("s-1")).citations).toEqual({ [kept.id]: kept });
    expect(getDraft(threadDraftKey("s-2")).citations).toEqual({ [kept.id]: kept });
    // Sent: the bodies go with the text.
    clearDraft(threadDraftKey("s-1"));
    clearDraft(threadDraftKey("s-2"));
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("ignores a stored quote body that is not well formed", () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, threads: { "s-1": "[Assistant quote](cf-cite://c1)" }, cites: { c1: { text: "no source" }, c2: "x" } }));
    expect(readStored().cites).toEqual({});
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: null } }, order: ["s-1"], loaded: true } as never);
    stop = startComposerDrafts();
    expect(getDraft(threadDraftKey("s-1")).citations).toEqual({});
  });

  it("drops a thread's unsent text when the thread is archived or removed, once the threads are known", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: {}, threads: { "s-1": "keep", "s-2": "typed while archived", "s-3": "removed" } }));
    useThreadsStore.setState({ byId: {}, order: [], loaded: false } as never);
    stop = startComposerDrafts();
    // Before the list is in, nothing is known to be gone.
    expect(getDraft(threadDraftKey("s-3")).text).toBe("removed");
    act(() => {
      useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: null }, "s-2": { id: "s-2", archivedAtMs: 5 } }, order: ["s-1", "s-2"], loaded: true } as never);
    });
    expect(getDraft(threadDraftKey("s-1")).text).toBe("keep");
    // Already archived when the list came in: its text was typed into the archived thread, and stays.
    expect(getDraft(threadDraftKey("s-2")).text).toBe("typed while archived");
    expect(useComposeStore.getState().drafts[threadDraftKey("s-3")]).toBeUndefined();
    act(() => {
      useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: 9 } } } as never);
    });
    // Archived now: its text goes; removed: its text goes.
    expect(useComposeStore.getState().drafts[threadDraftKey("s-1")]).toBeUndefined();
    expect(useComposeStore.getState().drafts[threadDraftKey("s-2")]).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored()).toEqual({ texts: {}, threads: {}, spaces: {}, cites: {} });
  });

  it("keeps text typed into an archived thread's composer while other threads change", async () => {
    const archived = { id: "s-a", archivedAtMs: 5 };
    useThreadsStore.setState({ byId: { "s-a": archived, "s-b": { id: "s-b", archivedAtMs: null, status: "busy" } }, order: ["s-a", "s-b"], loaded: true } as never);
    stop = startComposerDrafts();
    updateDraft(threadDraftKey("s-a"), { text: "Please also add a CHANGELOG entry for" });
    act(() => {
      useThreadsStore.setState({ byId: { "s-a": archived, "s-b": { id: "s-b", archivedAtMs: null, status: "idle" } } } as never);
    });
    expect(getDraft(threadDraftKey("s-a")).text).toBe("Please also add a CHANGELOG entry for");
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().threads).toEqual({ "s-a": "Please also add a CHANGELOG entry for" });
  });

  it("drops a draft's text once the layout no longer lists it (sent, discarded, cleared elsewhere)", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: { "d-1": "kept", "d-gone": "stale" } }));
    await seedLayout(DRAFTS([{ id: "d-1", label: "kept" }]));
    stop = startComposerDrafts();
    expect(getDraft("draft:d-1").text).toBe("kept");
    expect(useComposeStore.getState().drafts["draft:d-gone"]).toBeUndefined();
    await act(async () => {
      await seedLayout({ ...DRAFTS([]), rev: 2 });
    });
    expect(useComposeStore.getState().drafts["draft:d-1"]).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStoredTexts()).toEqual({});
  });

  it("keeps a draft being started though the layout does not list it yet", async () => {
    runLayoutCommand.mockImplementation(() => new Promise(() => undefined));
    stop = startComposerDrafts();
    updateDraft("web", { text: "hello" });
    composerTextChanged("t-c", "", "web");
    await act(async () => {
      await seedLayout({ ...DRAFTS([]), rev: 2 });
    });
    const id = Object.keys(useComposeStore.getState().drafts).find((k) => k.startsWith("draft:")) ?? "";
    expect(getDraft(id).text).toBe("hello");
    expect(useLayoutStore.getState().rev).toBe(2);
  });
});

describe("a space's No project composer text", () => {
  // Two spaces with no pane; `current` is the one the window shows.
  const EMPTY = (current: string, rev: number, ids = ["sp-a", "sp-b"]) => ({
    ...layoutOf(ids.map((id) => space(null, "", { id, name: id }))),
    currentSpaceId: current,
    rev,
  });

  it("is that space's own: another empty space starts empty, and switching back brings it back", async () => {
    await seedLayout(EMPTY("sp-a", 2));
    stop = startComposerDrafts();
    updateDraft("home:", { text: "Pear prompt typed in empty space" });
    await act(() => seedLayout(EMPTY("sp-b", 3)));
    expect(getDraft("home:").text).toBe("");
    await act(() => seedLayout(EMPTY("sp-a", 4)));
    expect(getDraft("home:").text).toBe("Pear prompt typed in empty space");
  });

  it("is kept across a reload, and stays the space's when a pane opens there: a No project tab shows it, and its first key makes it a draft, once", async () => {
    await seedLayout(EMPTY("sp-a", 2));
    stop = startComposerDrafts();
    updateDraft("home:", { text: "kept" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().spaces).toEqual({ "sp-a": "kept" });
    stop();
    // A reload: the store starts empty; the space's text comes back when the window shows it.
    useComposeStore.setState({ drafts: {} });
    resetComposerDrafts();
    stop = startComposerDrafts();
    expect(getDraft("home:").text).toBe("kept");
    // A pane opens in the space (a thread): the text is still the space's No project text.
    await act(() => seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-t", "thread", "s-1")]), "p-1", { id: "sp-a" }), space(null, "", { id: "sp-b" })]), rev: 5 }));
    expect(getDraft("home:").text).toBe("kept");
    // A No project compose tab in it shows that text; a key typed there starts one draft and leaves no copy behind.
    await act(() =>
      seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-t", "thread", "s-1"), tab("t-c", "compose", "", { key: "compose" })], "t-c"), "p-1", { id: "sp-a" }), space(null, "", { id: "sp-b" })]), rev: 6 }),
    );
    updateDraft("home:", { text: "kept!" });
    composerTextChanged("t-c", "", "home:");
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(runs.filter((r) => r.name === "composer.draft.start")).toHaveLength(1);
    expect(getDraft(`draft:${started()}`).text).toBe("kept!");
    expect(useComposeStore.getState().drafts["home:"]).toBeUndefined();
    // The window shows space B and back: nothing of A's text was left to move.
    await act(() => seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-c", "compose", "", { key: "compose:draft", params: { draft: started() } })]), "p-1", { id: "sp-a", drafts: [{ id: started(), label: "kept!", params: {} }] }), space(null, "", { id: "sp-b" })]), currentSpaceId: "sp-b", rev: 7 }));
    expect(getDraft(`draft:${started()}`).text).toBe("kept!");
    expect(useComposeStore.getState().drafts["space:sp-a"]).toBeUndefined();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored()).toMatchObject({ texts: { [started()]: "kept!" }, spaces: {} });
  });

  it("a pane opening does not hide it; another space does not show it", async () => {
    await seedLayout(EMPTY("sp-a", 2));
    stop = startComposerDrafts();
    updateDraft("home:", { text: "typed in a" });
    await act(() => seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-t", "thread", "s-1")]), "p-1", { id: "sp-a" }), space(null, "", { id: "sp-b" })]), rev: 3 }));
    expect(getDraft("home:").text).toBe("typed in a");
    await act(() => seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-t", "thread", "s-1")]), "p-1", { id: "sp-a" }), space(null, "", { id: "sp-b" })]), currentSpaceId: "sp-b", rev: 4 }));
    expect(getDraft("home:").text).toBe("");
    await act(() => seedLayout({ ...layoutOf([space(pane("p-1", [tab("t-t", "thread", "s-1")]), "p-1", { id: "sp-a" }), space(null, "", { id: "sp-b" })]), rev: 5 }));
    expect(getDraft("home:").text).toBe("typed in a");
  });


  it("goes with its space", async () => {
    await seedLayout(EMPTY("sp-a", 2));
    stop = startComposerDrafts();
    updateDraft("home:", { text: "in a" });
    await act(() => seedLayout(EMPTY("sp-b", 3, ["sp-b"])));
    expect(useComposeStore.getState().drafts["space:sp-a"]).toBeUndefined();
    expect(getDraft("home:").text).toBe("");
  });

  it("a send on its way stays where it is", async () => {
    await seedLayout(EMPTY("sp-a", 2));
    stop = startComposerDrafts();
    updateDraft("home:", { text: "sending", phase: "starting" });
    await act(() => seedLayout(EMPTY("sp-b", 3)));
    expect(getDraft("home:").text).toBe("sending");
    expect(useComposeStore.getState().drafts["space:sp-a"]).toBeUndefined();
  });
});
