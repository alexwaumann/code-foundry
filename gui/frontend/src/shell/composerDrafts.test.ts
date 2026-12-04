import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

// The draft verbs as the shell runs them (shell/commands.ts runLayoutCommand).
const runs: { name: string; args: Record<string, string> }[] = [];
const runLayoutCommand = vi.hoisted(() => vi.fn());
vi.mock("./commands", async (orig) => ({ ...(await orig<typeof import("./commands")>()), runLayoutCommand }));
// A project's branches (ListRefs), for the Branch from and Work in branch picks put back.
const listRefs = vi.hoisted(() => vi.fn());
vi.mock("@/api/project", async (orig) => ({ ...(await orig<typeof import("@/api/project")>()), listRefs }));

const { CLEAR_MS, LABEL_MS, STORAGE_KEY, composerTextChanged, readStored, readStoredTexts, resetComposerDrafts, startComposerDrafts } = await import("./composerDrafts");
const { clearDraft, getDraft, updateDraft, useComposeStore } = await import("@/stores/compose");
const { useThreadsStore } = await import("@/stores/threads");
const { threadDraftKey } = await import("@/lib/threadDraft");
const { resetLayout, useLayoutStore } = await import("@/stores/layout");
const { useProjectsStore } = await import("@/stores/projects");
const { useWorkspacesStore } = await import("@/stores/workspaces");
const { useSettingsStore } = await import("@/stores/settings");

/**
 * A compose tab becoming a draft as the user types (docs/notes/shell-16-sidebar.md): which verb
 * runs when, where the text is, and what is kept across a reload.
 */

const DRAFTS = (list: { id: string; label: string; params?: Record<string, string> }[]) =>
  layoutOf([space(pane("p-1", [tab("t-c", "compose", "", { key: "compose", params: list[0] ? { draft: list[0].id } : {} })]), "p-1", { drafts: list.map((d) => ({ ...d, params: d.params ?? {} })) })]);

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
  useProjectsStore.setState({ byId: {}, order: [], loaded: false });
  useWorkspacesStore.setState({ byId: {}, order: [], loaded: false });
  useSettingsStore.setState({ modelChoices: null });
  useComposeStore.setState({ refs: {} });
  listRefs.mockReset();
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
    expect(readStored()).toEqual({ texts: {}, threads: {}, spaces: {}, cites: {}, records: { texts: {}, threads: {}, spaces: {} } });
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

describe("a kept text's picks", () => {
  const PICKS = ["model", "effort", "permission", "worktree", "base", "projects", "workspace", "primary"] as const;
  /** A draft's picks, as the composer reads them. */
  const picksOf = (key: string) => Object.fromEntries(PICKS.map((k) => [k, getDraft(key)[k]]));
  const DEFAULTS = { model: null, effort: null, permission: "auto", worktree: null, base: null, projects: null, workspace: null, primary: null };

  const project = (id: string, worktrees = [`/${id}`]) => ({ id, name: id, path: `/${id}`, git: true, worktrees: worktrees.map((path, i) => ({ projectId: id, path, isMain: i === 0, branch: "", head: "", detached: false })) });
  const projectsIn = (...list: ReturnType<typeof project>[]) => {
    useProjectsStore.setState({ byId: Object.fromEntries(list.map((p) => [p.id, p])), order: list.map((p) => p.id), loaded: true } as never);
  };
  const workspacesIn = (...ids: string[]) => {
    useWorkspacesStore.setState({ byId: Object.fromEntries(ids.map((id) => [id, { id, name: id, members: [], defaultPrimary: "" }])), order: ids, loaded: true } as never);
  };
  const ready = (defaultBranch: string, ...branches: string[]) => ({ status: "ready" as const, branches, defaultBranch, error: null, outdated: false });
  /** A reload: the compose store starts empty and the stored text comes back. */
  const reload = () => {
    stop();
    useComposeStore.setState({ drafts: {} });
    resetComposerDrafts();
    stop = startComposerDrafts();
  };

  it("keeps a draft's picks with its text, only those made, and puts them back", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix", params: { project: "p1" } }, { id: "d-2", label: "Other" }]));
    stop = startComposerDrafts();
    const picks = { model: "m-opus", effort: "high", permission: "supervised", worktree: { kind: "existing", path: "/p1-wt" }, base: "dev", projects: ["p1", "p2"], workspace: "w1", primary: "p2" } as const;
    updateDraft("draft:d-1", { text: "Fix the badge", ...picks });
    // The default permission picked again is no pick: it keeps following the default.
    updateDraft("draft:d-2", { text: "Only the model", model: "m-opus", permission: "auto" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().records).toEqual({ texts: { "d-1": { picks }, "d-2": { picks: { model: "m-opus" } } }, threads: {}, spaces: {} });
    // Everything still exists: the lists are in, the branches listed already.
    projectsIn(project("p1", ["/p1", "/p1-wt"]), project("p2"));
    workspacesIn("w1");
    useSettingsStore.setState({ modelChoices: [{ value: "m-opus", label: "Opus" }] });
    useComposeStore.setState({ refs: { p1: ready("main", "dev"), p2: ready("main", "dev") } });
    reload();
    expect(picksOf("draft:d-1")).toEqual(picks);
    // A pick not made comes back null, so it follows the settings.
    expect(picksOf("draft:d-2")).toEqual({ ...DEFAULTS, model: "m-opus" });
    expect(listRefs).not.toHaveBeenCalled();
  });

  it("does not keep picks made on a composer with no text", async () => {
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    updateDraft("draft:d-1", { text: "  ", model: "m-opus", effort: "max" });
    updateDraft("home:", { model: "m-opus" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(localStorage.getItem(STORAGE_KEY)).toBeNull();
  });

  it("keeps a space's No project text's picks, and puts them back with it", async () => {
    await seedLayout({ ...layoutOf([space(null, "", { id: "sp-a" })]), rev: 2 });
    stop = startComposerDrafts();
    updateDraft("home:", { text: "kept", model: "m-opus", effort: "low", permission: "accept-edits" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().records.spaces).toEqual({ "sp-a": { picks: { model: "m-opus", effort: "low", permission: "accept-edits" } } });
    reload();
    // Before the models are in, nothing is known to be gone.
    expect(picksOf("home:")).toEqual({ ...DEFAULTS, model: "m-opus", effort: "low", permission: "accept-edits" });
    act(() => {
      useSettingsStore.setState({ modelChoices: [{ value: "m-opus", label: "Opus" }] });
    });
    expect(getDraft("home:").model).toBe("m-opus");
  });

  it("keeps no record for a thread's text: its composer has no picks", async () => {
    useThreadsStore.setState({ byId: { "s-1": { id: "s-1", archivedAtMs: null } }, order: ["s-1"], loaded: true } as never);
    stop = startComposerDrafts();
    updateDraft(threadDraftKey("s-1"), { text: "And the tests too" });
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored()).toMatchObject({ threads: { "s-1": "And the tests too" }, records: { threads: {} } });
  });

  it("puts a pick that is gone back to its default once its list is in, never before", async () => {
    const picks = { model: "retired", effort: "high", worktree: { kind: "existing", path: "/gone" }, base: "dev", projects: ["p1", "gone"], workspace: "w-gone", primary: "workspace" };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: { "d-1": "Fix" }, records: { texts: { "d-1": { picks } } } }));
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix", params: { project: "p1" } }]));
    stop = startComposerDrafts();
    expect(picksOf("draft:d-1")).toEqual({ ...DEFAULTS, ...picks });
    // The projects are in, the workspaces not yet: a workspace not loaded is not a workspace removed.
    act(() => {
      projectsIn(project("p1"));
    });
    expect(picksOf("draft:d-1")).toEqual({ ...DEFAULTS, ...picks });
    act(() => {
      workspacesIn("w-other");
    });
    expect(picksOf("draft:d-1")).toEqual({ ...DEFAULTS, model: "retired", effort: "high", projects: ["p1"], workspace: "" });
    act(() => {
      useSettingsStore.setState({ modelChoices: [{ value: "m-opus", label: "Opus" }] });
    });
    expect(getDraft("draft:d-1").model).toBeNull();
    // The base went with the project, so no branch needed listing.
    expect(listRefs).not.toHaveBeenCalled();
    await act(() => vi.advanceTimersByTimeAsync(500));
    expect(readStored().records.texts).toEqual({ "d-1": { picks: { effort: "high", projects: ["p1"], workspace: "" } } });
  });

  it("leaves a pick the user changed before its list came in", async () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: { "d-1": "Fix" }, records: { texts: { "d-1": { picks: { model: "retired", projects: ["gone"] } } } } }));
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix", params: { project: "p1" } }]));
    stop = startComposerDrafts();
    updateDraft("draft:d-1", { model: "unknown-too", projects: ["gone", "p1"] });
    act(() => {
      projectsIn(project("p1"));
      workspacesIn();
      useSettingsStore.setState({ modelChoices: [{ value: "m-opus", label: "Opus" }] });
    });
    expect(getDraft("draft:d-1")).toMatchObject({ model: "unknown-too", projects: ["gone", "p1"] });
  });

  it("lists the branches of a Branch from or Work in branch put back, and drops the one that is gone", async () => {
    listRefs.mockImplementation((id: string) => (id === "p1" ? Promise.resolve({ refs: [], defaultRef: "main", branches: ["feat"], defaultBranch: "main" }) : Promise.reject(new Error("no git"))));
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        texts: { "d-1": "Fix", "d-2": "Other" },
        records: { texts: { "d-1": { picks: { base: "gone", worktree: { kind: "branch", name: "feat" } } }, "d-2": { picks: { base: "gone" } } } },
      }),
    );
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix", params: { project: "p1" } }, { id: "d-2", label: "Other", params: { project: "p2" } }]));
    stop = startComposerDrafts();
    // Not before the projects are in: which of them are git is not known.
    expect(listRefs).not.toHaveBeenCalled();
    act(() => {
      projectsIn(project("p1"), project("p2"));
      workspacesIn();
    });
    expect(listRefs.mock.calls.map((c: unknown[]) => c[0])).toEqual(["p1", "p2"]);
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(getDraft("draft:d-1")).toMatchObject({ base: null, worktree: { kind: "branch", name: "feat" } });
    // Its branches could not be listed: nothing is known to be gone.
    expect(getDraft("draft:d-2").base).toBe("gone");
  });

  it("reads a document written before picks were kept: the text and quotes come back, the picks default", () => {
    const cite = { id: "c1", threadId: "s-1", itemId: "i-1", text: "quoted", comment: "", start: 0, end: 6, prefix: "", suffix: "" };
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: { "d-1": "See [Assistant quote](cf-cite://c1)" }, threads: {}, spaces: {}, cites: { c1: cite } }));
    return seedLayout(DRAFTS([{ id: "d-1", label: "See" }])).then(() => {
      stop = startComposerDrafts();
      expect(getDraft("draft:d-1")).toMatchObject({ text: "See [Assistant quote](cf-cite://c1)", citations: { c1: cite } });
      expect(picksOf("draft:d-1")).toEqual(DEFAULTS);
    });
  });

  it("ignores stored picks that are not well formed, keeping the rest", async () => {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        v: 1,
        texts: { "d-1": "Fix", "d-2": "Other" },
        records: { texts: { "d-1": { picks: { model: 5, permission: "bypassPermissions", worktree: "new", projects: "p1", effort: "high" } }, "d-2": "x", "d-gone": { picks: { model: "m" } } }, threads: [1], spaces: "z" },
      }),
    );
    expect(readStored().records).toEqual({ texts: { "d-1": { picks: { effort: "high" } } }, threads: {}, spaces: {} });
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, texts: { "d-1": "Fix" }, records: "garbage" }));
    expect(readStored().records).toEqual({ texts: {}, threads: {}, spaces: {} });
    await seedLayout(DRAFTS([{ id: "d-1", label: "Fix" }]));
    stop = startComposerDrafts();
    expect(picksOf("draft:d-1")).toEqual(DEFAULTS);
  });
});
