import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { FileWriteView } from "@/test/fakeUnsaved";
import { answerButton, answerConfirm, useConfirmStore } from "./confirm";
import { useFileEditStore } from "./fileEdit";
import { confirmRestartOverHeld, guardArchive, guardRemove, guardRemoveSpace, guardRestart, guardSpaceRemoveCommand, spaceRemoved, startFileEditGuards, threadsArchived, threadsRemoved } from "./fileEditGuards";
import { guardCommand } from "./commandGuards";
import { layoutOf, pane, seedLayout, space, tab as layoutTab } from "@/test/shellLayout";
import { applyLayoutOp } from "@/api/layout";
import { openTab } from "@/shell/host";
import { fileTab } from "@/surfaces/fileTarget";
import { layoutSettled, resetFakeLayout } from "@/test/fakeLayout";
import { useLayoutStore } from "./layout";
import { useHealthStore } from "./health";
import { useThreadsStore } from "./threads";
import { markUnheld } from "./pageUnheld";
import { fakeDaemon, fakeUnsaved, resetFakeUnsaved } from "@/test/fakeUnsaved";

vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
const api = vi.hoisted(() => ({ write: vi.fn() }));
// The daemon holds the unsaved text, and saves it through the writes the tests answer.
vi.mock("@/api/unsaved", async (orig) => (await import("@/test/fakeUnsaved")).fakeUnsavedApi(await orig(), (...a) => api.write(...a) as Promise<FileWriteView>));

const tab = fileTab({ project: "", base: "/w", path: ".env" });
const PANEL = "thread:s-1";
const ctx = { activeThreadId: "s-1" };

const thread = (id: string, archived: boolean) => ({ id, name: `Thread ${id}`, archivedAtMs: archived ? 1 : null });

/** The daemon holds text of .env that the page of a File tab typed. */
function heldEnv(): void {
  fakeUnsaved.edit("/w/.env", "/w/.env", "a=22\n", "4:100");
  useFileEditStore.setState({ held: { "/w/.env": "/w/.env" } });
}

/** Thread s-1's .env with unsaved text, its tab open or (`putAway`) closed with its thread. */
async function unsaved(putAway = false): Promise<void> {
  openTab(PANEL, tab);
  await layoutSettled();
  heldEnv();
  if (putAway) {
    await applyLayoutOp({ op: "close_thread", thread: "s-1" });
    await layoutSettled();
  }
}

/** The text the daemon holds of .env; undefined once it went. */
const kept = () => fakeUnsaved.get("/w/.env")?.text;

/** .env saved elsewhere: nothing of it is held. */
function clean(): void {
  fakeUnsaved.discard("/w/.env", "");
  useFileEditStore.setState({ held: {} });
}

beforeEach(async () => {
  await resetFakeLayout("spaces");
  api.write.mockReset();
  resetFakeUnsaved();
  useThreadsStore.setState({ order: ["s-1", "s-3"], byId: { "s-1": thread("s-1", false), "s-3": thread("s-3", false) } as never });
  // The daemon answers: while it does not, the window's relaunch asks about every text it has.
  useHealthStore.setState({ status: "ok", health: { pid: 1 } as never, error: null });
});

afterEach(() => {
  useFileEditStore.setState({ held: {} });
  useConfirmStore.setState({ pending: null });
});

describe("archiving a thread with unsaved files", () => {
  it.each([
    ["archived=true", { archived: "true" }, ["s-1"]],
    ["the toggle on a live thread", {}, ["s-1"]],
    ["archived=false", { archived: "false" }, []],
    ["several", { thread: "s-1,s-3" }, ["s-1", "s-3"]],
  ])("archives the threads %s names", (_name, args, want) => {
    expect(threadsArchived(args, ctx)).toEqual(want);
  });

  it("the toggle on an archived thread unarchives it: nothing to ask", () => {
    useThreadsStore.setState({ byId: { "s-1": thread("s-1", true) } as never });
    expect(threadsArchived({}, ctx)).toEqual([]);
  });

  it("asks for each unsaved file, open or put away; Keep editing stops the archive and keeps the text", async () => {
    await unsaved(true);
    const asked = guardArchive({ archived: "true" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Save changes to .env?", text: "This closes the file for good. Unsaved text is lost unless you save it.", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save" }], cancelLabel: "Keep editing" } });
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
    expect(kept()).toBe("a=22\n");
  });

  it("Discard lets the archive go, writing nothing", async () => {
    await unsaved();
    const asked = guardArchive({ archived: "true" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerButton("discard");
    await expect(asked).resolves.toBe(true);
    expect(api.write).not.toHaveBeenCalled();
  });

  it("another thread's archive, an unarchive or a file saved since asks nothing", async () => {
    await unsaved();
    expect(guardArchive({ archived: "true" }, { activeThreadId: "s-3" })).toBe(true);
    expect(guardArchive({ archived: "false" }, ctx)).toBe(true);
    clean();
    expect(guardArchive({ archived: "true" }, ctx)).toBe(true);
  });
});

describe("removing a thread with unsaved files", () => {
  it.each([
    ["one", { thread: "s-3" }, ["s-3"]],
    ["several, trimmed", { thread: "s-1, s-3," }, ["s-1", "s-3"]],
    ["nothing: the thread in view", {}, ["s-1"]],
  ])("removes the threads %s names", (_name, args, want) => {
    expect(threadsRemoved(args, ctx)).toEqual(want);
  });

  it("resolves a unique suffix through the full tree, including an owned creator outside sidebar order", () => {
    const byId = {
      "s-1234abcd": thread("s-1234abcd", false),
      owned: { ...thread("owned", false), createdBy: "s-1234abcd" },
      "s-1": { ...thread("s-1", false), createdBy: "owned" },
    };
    useThreadsStore.setState({ byId: byId as never, order: ["s-1234abcd", "s-1"], owned: ["owned"] });
    expect(threadsRemoved({ thread: "abcd" }, ctx)).toEqual(["s-1234abcd", "owned", "s-1"]);
  });

  it.each(["keep", "discard", "save", "save failed"])("guards a put-away grandchild through an archived creator: %s", async (choice) => {
    await unsaved(true);
    const byId = {
      lead: thread("lead", false),
      worker: { ...thread("worker", true), createdBy: "lead" },
      "s-1": { ...thread("s-1", false), createdBy: "worker" },
      fork: { ...thread("fork", false), parentId: "lead" },
    };
    useThreadsStore.setState({ byId: byId as never, order: Object.keys(byId) });
    const args = { thread: "lead,worker,lead" };
    expect(threadsRemoved(args, ctx)).toEqual(["lead", "worker", "s-1"]);
    if (choice === "save failed") api.write.mockRejectedValueOnce(new Error("read only"));
    else api.write.mockResolvedValueOnce({ path: "/w/.env", size: 5, modifiedAtMs: 200, conflict: false, notFound: false });
    const asked = guardRemove(choice === "save" ? { thread: "lead" } : args, ctx);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.title).toBe("Save changes to .env?");
    });
    if (choice === "discard") answerButton("discard");
    else answerConfirm(choice !== "keep");
    const proceed = choice === "save" || choice === "discard";
    await expect(asked).resolves.toBe(proceed);
    expect(api.write).toHaveBeenCalledTimes(choice.startsWith("save") ? 1 : 0);
    await vi.waitFor(() => {
      expect(fakeUnsaved.has("/w/.env")).toBe(!proceed);
    });
  });

  it("asks for each unsaved file, open or put away; Keep editing stops the removal and keeps the text", async () => {
    await unsaved(true);
    const asked = guardRemove({ thread: "s-1" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).toMatchObject({ options: { title: "Save changes to .env?", text: "This closes the file for good. Unsaved text is lost unless you save it.", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save" }], cancelLabel: "Keep editing" } });
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
    expect(kept()).toBe("a=22\n");
  });

  it("several threads say so; Discard lets the removal go", async () => {
    await unsaved();
    const asked = guardRemove({ thread: "s-1,s-3" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("This closes the file for good. Unsaved text is lost unless you save it.");
    });
    answerButton("discard");
    await expect(asked).resolves.toBe(true);
  });

  it("another thread's removal or a file saved since asks nothing, at once", async () => {
    await unsaved();
    expect(guardRemove({ thread: "s-3" }, ctx)).toBe(true);
    clean();
    expect(guardRemove({}, ctx)).toBe(true);
  });
});

describe("removing a space with unsaved files", () => {
  it("asks about its threads' unsaved files when it archives them, not another space's", async () => {
    await unsaved();
    expect(useLayoutStore.getState().currentSpaceId).toBe("sp-main");
    expect(guardRemoveSpace("sp-review", true)).toBe(true);
    const asked = guardRemoveSpace("sp-main", true);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("This closes the file for good. Unsaved text is lost unless you save it.");
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
  });

  it("moving its threads keeps their files: nothing asked", async () => {
    await unsaved();
    expect(guardRemoveSpace("sp-main", false)).toBe(true);
  });

  // Two spaces: Main (sp-a) and Other (sp-b). Each File tab shows `.env` (one key per thread, or
  // "" unlinked); `where` says which space holds it.
  const envParams = fileTab({ project: "", base: "/w", path: ".env" }).params;
  async function seedSpaces(tabs: { id: string; where: "sp-a" | "sp-b"; thread?: string; stays?: boolean }[], spaces: ("sp-a" | "sp-b")[] = ["sp-a", "sp-b"]): Promise<void> {
    const of = (sp: string) => tabs.filter((t) => t.where === sp).map((t) => layoutTab(t.id, "file", t.thread ?? "", { params: envParams, stays: t.stays ?? false }));
    const names: Record<string, string> = { "sp-a": "Main", "sp-b": "Other" };
    await seedLayout(layoutOf(spaces.map((id) => space(of(id).length > 0 ? pane(`p-${id}`, of(id)) : null, of(id).length > 0 ? `p-${id}` : "", { id, name: names[id] ?? id })), 5));
  }

  it.each([
    ["an unlinked File tab, moving", [{ id: "t-f", where: "sp-a" as const }], false, "ask"],
    ["an unlinked File tab, archiving", [{ id: "t-f", where: "sp-a" as const }], true, "ask"],
    ["the same unlinked file open in another space too", [{ id: "t-f", where: "sp-a" as const }, { id: "t-g", where: "sp-b" as const }], false, "none"],
    ["an unlinked File tab of another space", [{ id: "t-f", where: "sp-b" as const }], false, "none"],
  ])("%s", async (_name, tabs, archive, want) => {
    await seedSpaces(tabs);
    heldEnv();
    const asked = guardRemoveSpace("sp-a", archive);
    if (want === "none") {
      expect(asked).toBe(true);
      return;
    }
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("This closes the file for good. Unsaved text is lost unless you save it.");
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
  });

  it("a linked File tab with Closes with thread off is closed: asked even when moving; one that goes with its thread is not", async () => {
    await seedSpaces([{ id: "t-f", where: "sp-a", thread: "s-1", stays: true }]);
    heldEnv();
    const asked = guardRemoveSpace("sp-a", false);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("This closes the file for good. Unsaved text is lost unless you save it.");
    });
    answerButton("discard");
    await expect(asked).resolves.toBe(true);

    await seedSpaces([{ id: "t-f", where: "sp-a", thread: "s-1", stays: false }]);
    heldEnv();
    expect(guardRemoveSpace("sp-a", false)).toBe(true);
  });

  it("archiving asks about a thread's file once, though its tab stays and closes", async () => {
    await seedSpaces([{ id: "t-f", where: "sp-a", thread: "s-1", stays: true }]);
    useLayoutStore.setState((l) => ({ threads: { ...l.threads, "s-1": { remembered: [], ...l.threads["s-1"], space: "sp-a" } as never }, defaultSpaceId: "sp-a" }));
    heldEnv();
    const asked = guardRemoveSpace("sp-a", true);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      // Archiving leaves the tab, which stays; the removal closes it.
      expect(useConfirmStore.getState().pending?.options.text).toBe("This closes the file for good. Unsaved text is lost unless you save it.");
    });
    answerButton("discard");
    await expect(asked).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("the last space or an unknown one asks nothing: the daemon refuses it", async () => {
    await seedSpaces([{ id: "t-f", where: "sp-a" }], ["sp-a"]);
    heldEnv();
    expect(guardRemoveSpace("sp-a", true)).toBe(true);
    expect(guardRemoveSpace("sp-zzz", false)).toBe(true);
  });

  it.each([
    ["no space: the current one", {}, "sp-a"],
    ["an id", { space: "sp-b" }, "sp-b"],
    ["a name, any case", { space: "other" }, "sp-b"],
    ["a unique id suffix", { space: "p-b" }, ""],
    ["an unknown name", { space: "nope" }, ""],
  ])("space.remove names %s", async (_name, args, want) => {
    await seedSpaces([]);
    expect(spaceRemoved(args, useLayoutStore.getState())).toBe(want);
  });

  it("a suffix resolves as the daemon's does (four characters at least, one match)", async () => {
    await seedLayout(layoutOf([space(null, "", { id: "sp-aaaa1111", name: "Main" }), space(null, "", { id: "sp-bbbb2222", name: "Other" })], 5));
    expect(spaceRemoved({ space: "2222" }, useLayoutStore.getState())).toBe("sp-bbbb2222");
    expect(spaceRemoved({ space: "222" }, useLayoutStore.getState())).toBe("");
  });

  it.each([
    ["moving", { space: "sp-a" }],
    ["archiving", { space: "Main", archive: "true" }],
  ])("the palette or a key's space.remove asks when %s closes an unlinked unsaved file", async (_name, args) => {
    await seedSpaces([{ id: "t-f", where: "sp-a" }]);
    heldEnv();
    const asked = guardSpaceRemoveCommand(args);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending).not.toBeNull();
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
    expect(guardSpaceRemoveCommand({ space: "nope" })).toBe(true);
  });
});

describe("restarting with unsaved files", () => {
  it("clean: true at once", () => {
    expect(guardRestart()).toBe(true);
  });

  it("asks nothing about the text the daemon holds, its tab put away too: the daemon's own question names it", async () => {
    await unsaved(true);
    expect(guardRestart()).toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
    expect(fakeUnsaved.has("/w/.env")).toBe(true);
  });
});

describe("a tab whose page has text that Code Foundry does not hold", () => {
  /**
   * Thread s-1's .env open in a tab whose page marks such text, until the test ends or the mark is
   * taken back. `handIn` is how the page hands it in when asked; without, it cannot.
   */
  async function unheld(handIn?: () => Promise<boolean>): Promise<() => void> {
    openTab(PANEL, tab);
    await layoutSettled();
    const id = Object.values(useLayoutStore.getState().tabs).find((t) => t.thread === "s-1")?.id ?? "";
    expect(id).not.toBe("");
    const unmark = markUnheld(id, handIn);
    onTestFinished(unmark);
    return unmark;
  }
  const asking = () => useConfirmStore.getState().pending;
  const question: Record<string, unknown> = { options: { title: expect.stringMatching(/^Discard your text in /) as unknown, buttons: [{ label: "Discard" }], cancelLabel: "Keep editing" } };
  /** The question about such text, once its page has had the time to hand it in. */
  const asked = () => vi.waitFor(() => { expect(asking()).toMatchObject(question); });

  it("asks before a restart, the window's relaunch too; Keep editing stops it, Discard lets it go", async () => {
    const unmark = await unheld();
    for (const args of [{}, { window: "true" }] as Record<string, string>[]) {
      const kept = guardRestart(args);
      await asked();
      answerConfirm(false);
      await expect(kept).resolves.toBe(false);
    }
    const goes = guardRestart();
    await asked();
    answerConfirm(true);
    await expect(goes).resolves.toBe(true);
    unmark();
    expect(guardRestart()).toBe(true);
  });

  it("asks before its thread is archived or removed, not another thread's", async () => {
    const unmark = await unheld();
    expect(guardArchive({ thread: "s-3" }, ctx)).toBe(true);
    expect(guardRemove({ thread: "s-3" }, ctx)).toBe(true);
    const archive = guardArchive({ archived: "true" }, ctx);
    await asked();
    answerConfirm(false);
    await expect(archive).resolves.toBe(false);
    const remove = guardRemove({ thread: "s-1" }, ctx);
    await asked();
    answerConfirm(true);
    await expect(remove).resolves.toBe(true);
    unmark();
  });

  it("asks before its space is removed, also when the removal only puts its linked tab away", async () => {
    await unheld();
    expect(guardRemoveSpace("sp-review", false)).toBe(true);
    const removal = guardRemoveSpace("sp-main", false);
    await asked();
    answerConfirm(false);
    await expect(removal).resolves.toBe(false);
  });

  it("has the page hand the text in first, and then asks about it as text Code Foundry holds, with Save", async () => {
    // Typed a moment ago: the page hands it in when asked, and the window hears that it is held.
    await unheld(() => {
      heldEnv();
      return Promise.resolve(true);
    });
    const archive = guardArchive({ archived: "true" }, ctx);
    await vi.waitFor(() => { expect(asking()).toMatchObject({ options: { title: "Save changes to .env?", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save" }], cancelLabel: "Keep editing" } }); });
    answerConfirm(false);
    await expect(archive).resolves.toBe(false);
    expect(fakeUnsaved.get("/w/.env")?.text).toBe("a=22\n");
  });
});

describe("a File tab whose text the daemon holds", () => {
  const question = () => useConfirmStore.getState().pending;
  const layoutId = () => Object.values(useLayoutStore.getState().tabs).find((t) => t.params.path === "/w/.env")?.id ?? "";

  it.each([["put away", true], ["open", false]])("archiving its thread asks about it, its tab %s; Keep editing stops it and keeps the text", async (_name, putAway) => {
    await unsaved(putAway);
    const asked = guardArchive({ archived: "true" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(question()).toMatchObject({ options: { title: "Save changes to .env?", text: "This closes the file for good. Unsaved text is lost unless you save it.", buttons: [{ id: "discard", label: "Discard", destructive: true }, { id: "save" }], cancelLabel: "Keep editing" } });
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
    expect(kept()).toBe("a=22\n");
  });

  it.each([["open", false], ["put away", true]])("Discard of one file and Keep editing of the next drops neither, their tabs %s, also once they close later without a question", async (_name, putAway) => {
    openTab(PANEL, fileTab({ project: "", base: "/w", path: "b.txt" }));
    await unsaved(putAway);
    fakeUnsaved.edit("/w/b.txt", "/w/b.txt", "b=2\n", "4:100");
    useFileEditStore.setState({ held: { "/w/.env": "/w/.env", "/w/b.txt": "/w/b.txt" } });
    const asked = guardArchive({ archived: "true" }, ctx);
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(question()).not.toBeNull();
    });
    const first = question()?.options.title;
    answerButton("discard");
    await vi.waitFor(() => {
      expect(question()?.options.title).toMatch(/^Save changes to (\.env|b\.txt)\?$/);
      expect(question()?.options.title).not.toBe(first);
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
    // The thread's model archives it: the tabs go, and nothing asks.
    if (!putAway) await applyLayoutOp({ op: "close_thread", thread: "s-1" });
    await layoutSettled();
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.get("/w/.env")?.text).toBe("a=22\n");
    expect(fakeUnsaved.get("/w/b.txt")?.text).toBe("b=2\n");
  });

  it("another thread's archive or removal asks nothing", async () => {
    await unsaved();
    expect(guardArchive({ archived: "true" }, { activeThreadId: "s-3" })).toBe(true);
    expect(guardRemove({ thread: "s-3" }, ctx)).toBe(true);
  });

  it("Discard drops a put-away tab's text at once", async () => {
    await unsaved(true);
    const asked = guardArchive({ archived: "true" }, ctx);
    answerButton("discard");
    await expect(asked).resolves.toBe(true);
    await vi.waitFor(() => {
      expect(fakeUnsaved.has("/w/.env")).toBe(false);
    });
  });

  it("Discard drops an open tab's text once the tab has gone with its thread", async () => {
    await unsaved();
    const asked = guardRemove({ thread: "s-1" }, ctx);
    answerButton("discard");
    await expect(asked).resolves.toBe(true);
    await new Promise((r) => setTimeout(r, 20));
    expect(fakeUnsaved.has("/w/.env")).toBe(true);
    await applyLayoutOp({ op: "close_tab", tab: layoutId() });
    await layoutSettled();
    await vi.waitFor(() => {
      expect(fakeUnsaved.has("/w/.env")).toBe(false);
    });
  });

  it("a restart and the window's relaunch ask nothing and keep it: the daemon's question names it, and the window hands it in again", async () => {
    await unsaved();
    expect(guardRestart({ window: "true" })).toBe(true);
    expect(guardRestart()).toBe(true);
    expect(question()).toBeNull();
    expect(fakeUnsaved.has("/w/.env")).toBe(true);
  });
});

describe("the update dialog's restart", () => {
  it("names the unsaved text no tab here asked about, and waits for a yes", async () => {
    // A file and a link to it: one file.
    useFileEditStore.setState({ held: { "/Users/dev/notes.md": "/Users/dev/notes.md", "/Users/dev/link.md": "/Users/dev/notes.md" }, heldKnown: true });
    const asked = confirmRestartOverHeld();
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("The unsaved text in ~/notes.md is lost.");
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
  });

  it("with none held, goes on at once", () => {
    useFileEditStore.setState({ held: {}, heldKnown: true });
    expect(confirmRestartOverHeld()).toBe(true);
  });

  it("before the first list of what the daemon holds has come, reads it, and with none held goes on without a question", async () => {
    // The window has just opened: nothing is known yet, and nothing failed.
    useFileEditStore.setState({ held: {}, heldKnown: false });
    await expect(confirmRestartOverHeld()).resolves.toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("before the first list has come, reads it, and names what it says is held", async () => {
    heldEnv();
    useFileEditStore.setState({ held: {}, heldKnown: false });
    const asked = confirmRestartOverHeld();
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("The unsaved text in /w/.env is lost.");
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
  });

  it("asks when what the daemon holds could not be read, and says so", async () => {
    useFileEditStore.setState({ held: {}, heldKnown: false });
    fakeDaemon.down = true;
    const asked = confirmRestartOverHeld();
    if (asked === true) throw new Error("did not ask");
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("Code Foundry could not read which files have unsaved text: any it holds is lost.");
    });
    answerConfirm(false);
    await expect(asked).resolves.toBe(false);
  });
});

describe("startFileEditGuards", () => {
  it("guards archive, remove and space.remove (not app.restart, whose question the daemon asks), and its removal lets them all through", async () => {
    await unsaved();
    const ui = { activeThreadId: "s-1" } as never;
    const stop = startFileEditGuards();
    try {
      expect(guardCommand("app.restart", { window: "true" }, ui)).toBe(true);
      expect(guardCommand("app.restart", {}, ui)).toBe(true);
      expect(useConfirmStore.getState().pending).toBeNull();
      for (const [name, args] of [["thread.archive", { archived: "true" }], ["thread.remove", {}]] as const) {
        const asked = guardCommand(name, args, ui);
        expect(asked, name).not.toBe(true);
        await vi.waitFor(() => {
          expect(useConfirmStore.getState().pending).not.toBeNull();
        });
        answerConfirm(false);
        await expect(asked).resolves.toBe(false);
      }
      // The thread's file goes with an archive of its space: asked.
      const asked = guardCommand("space.remove", { space: "sp-main", archive: "true" }, ui);
      expect(asked).not.toBe(true);
      await vi.waitFor(() => {
        expect(useConfirmStore.getState().pending).not.toBeNull();
      });
      answerConfirm(false);
      await expect(asked).resolves.toBe(false);
    } finally {
      stop();
    }
    for (const name of ["thread.archive", "thread.remove", "space.remove", "app.restart"]) expect(guardCommand(name, { archived: "true", space: "sp-main", archive: "true" }, ui), name).toBe(true);
  });
});
