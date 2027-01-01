import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UiContextView } from "@/api/command";
import type { LayoutTabView } from "@/api/layout";
import { layoutOf, pane, row, seedLayout, space, tab } from "@/test/shellLayout";
import { guardCommand } from "./commandGuards";
import { answerConfirm, useConfirmStore } from "./confirm";
import { THREADS_OPEN_AS_KEY } from "@/shell/threadsOpenAs";
import { markUnheld } from "./pageUnheld";
import { useSettingsStore } from "./settings";
import { useTerminalsStore } from "./terminals";
import { useThreadsStore } from "./threads";
import { guardArgs, pageActFirst, spaceByRef, startUnheldGuards } from "./unheldGuards";

// Main: threads s-1 and s-3 in p-1; in p-2 s-1's file (f-1), one of s-1's that stays (f-2), s-3's
// (f-3) and one of s-2's (f-c), a thread s-1 made, whose own tab is not open; an unlinked file in
// p-3. Other: thread s-4 in p-b.
const file = (id: string, thread: string, stays = false): LayoutTabView => tab(id, "file", thread, { name: `${id}.txt`, stays });
const MAIN = () =>
  space(row("r-1", [pane("p-1", [tab("t-s1", "thread", "s-1"), tab("t-s3", "thread", "s-3")]), pane("p-2", [file("f-1", "s-1"), file("f-2", "s-1", true), file("f-3", "s-3"), file("f-c", "s-2")]), pane("p-3", [file("f-u", "")])]), "p-2", { id: "sp-a", name: "Main" });
const OTHER = (tabs: LayoutTabView[] = [tab("t-s4", "thread", "s-4")]) => space(pane("p-b", tabs), "p-b", { id: "sp-b", name: "Other" });

async function seed(other?: LayoutTabView[]): Promise<void> {
  const l = layoutOf([MAIN(), OTHER(other)], 3);
  const home = (threadId: string, spaceId: string) => ({ threadId, spaceId, quick: null, remembered: [], rememberedPaneId: "", info: null });
  await seedLayout({ ...l, threads: [home("s-1", "sp-a"), home("s-2", "sp-a"), home("s-3", "sp-a"), home("s-4", "sp-b")] });
}

const thread = (id: string, createdBy = "") => ({ id, name: `Thread ${id}`, archivedAtMs: null, createdBy });
const ctx = { activeThreadId: "s-1" } as UiContextView;
const marks: (() => void)[] = [];
/** These tabs' pages hold text Code Foundry does not. */
const unheld = (...ids: string[]) => {
  for (const id of ids) marks.push(markUnheld(id));
};

let stop = () => {};
beforeEach(async () => {
  await seed();
  useThreadsStore.setState({ order: ["s-1", "s-3", "s-4"], byId: { "s-1": thread("s-1"), "s-2": thread("s-2", "s-1"), "s-3": thread("s-3"), "s-4": thread("s-4") } as never });
  stop = startUnheldGuards();
});

afterEach(() => {
  stop();
  for (const unmark of marks.splice(0)) unmark();
  useConfirmStore.setState({ pending: null });
  useSettingsStore.setState({ snapshot: null });
});

/** The questions a command asks, in turn, answered with Keep editing at `keepAt` (else Discard each); then whether it ran. */
async function questions(name: string, args: Record<string, string>, keepAt = -1): Promise<{ titles: string[]; ran: boolean }> {
  return answered(guardCommand(name, args, ctx), keepAt);
}

/** The questions before a page's act of the thread s-1, as questions has them. */
function pageQuestions(name: string, args: object, keepAt = -1): Promise<{ titles: string[]; ran: boolean }> {
  return answered(pageActFirst(name, JSON.stringify(args), "s-1"), keepAt);
}

async function answered(answer: true | Promise<boolean>, keepAt = -1): Promise<{ titles: string[]; ran: boolean }> {
  const titles: string[] = [];
  if (answer === true) return { titles, ran: true };
  let last: unknown = null;
  const take = () => {
    const p = useConfirmStore.getState().pending;
    if (!p || p === last) return;
    last = p;
    titles.push(p.options.title);
    const yes = titles.length - 1 !== keepAt;
    queueMicrotask(() => {
      answerConfirm(yes);
    });
  };
  const unsub = useConfirmStore.subscribe(take);
  take();
  try {
    return { titles, ran: await answer };
  } finally {
    unsub();
  }
}

const ask = (id: string) => `Discard your text in ${id}.txt?`;

describe("snoozing a thread", () => {
  it("asks about its linked tabs that hold such text, not those that stay or another thread's; Keep editing stops it", async () => {
    unheld("f-1", "f-2", "f-u");
    expect(await questions("thread.snooze", { thread: "s-1", at: "2h" })).toEqual({ titles: [ask("f-1")], ran: true });
    expect(await questions("thread.snooze", { save: "true" }, 0)).toEqual({ titles: [ask("f-1")], ran: false });
    expect(await questions("thread.snooze", { thread: "s-3" })).toEqual({ titles: [], ran: true });
  });

  it("asks nothing for text Code Foundry holds, nor when a snooze ends", () => {
    expect(guardCommand("thread.snooze", { thread: "s-1" }, ctx)).toBe(true);
    unheld("f-1");
    expect(guardCommand("thread.snooze", { thread: "s-1", snoozed: "false" }, ctx)).toBe(true);
  });

  it("asks about each of several threads' tabs in turn", async () => {
    unheld("f-1", "f-3");
    expect(await questions("thread.snooze", { thread: "s-1,s-3" })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
  });

  it("takes a child's linked tab with its lead, unless the child's own tab stays open in the space", async () => {
    unheld("f-c");
    expect(await questions("thread.snooze", { thread: "s-1" })).toEqual({ titles: [ask("f-c")], ran: true });
    await seedLayout(layoutOf([space(row("r-1", [pane("p-1", [tab("t-s1", "thread", "s-1"), tab("t-s2", "thread", "s-2")]), pane("p-2", [file("f-c", "s-2")])]), "p-1", { id: "sp-a", name: "Main" })], 4));
    expect(guardCommand("thread.snooze", { thread: "s-1" }, ctx)).toBe(true);
  });
});

describe("closing a thread's tab", () => {
  it("asks about the linked tabs it puts away: by its tab, --thread, --others and its pane's close", async () => {
    unheld("f-1");
    for (const args of [{ tab: "t-s1" }, { thread: "s-1" }, { thread: "active" }, { tab: "t-s3", others: "true" }] as Record<string, string>[]) {
      expect(await questions("tab.close", args), JSON.stringify(args)).toEqual({ titles: [ask("f-1")], ran: true });
    }
    expect(await questions("pane.close", { pane: "p-1" })).toEqual({ titles: [ask("f-1")], ran: true });
  });

  it("leaves the tabs it closes itself to their own question, and asks nothing for a close of no thread", () => {
    unheld("f-1", "f-u");
    expect(guardCommand("tab.close", { tab: "f-1" }, ctx)).toBe(true);
    expect(guardCommand("tab.close", { tab: "f-2", others: "true" }, ctx)).toBe(true);
    expect(guardCommand("tab.close", {}, ctx)).toBe(true); // the focused tab: f-1
    expect(guardCommand("pane.close", { pane: "p-2" }, ctx)).toBe(true);
    expect(guardCommand("tab.close", { tab: "t-s3" }, ctx)).toBe(true);
  });
});

describe("moving a thread to another space", () => {
  it("asks about the linked tabs it takes along; to its own space or one that is not, nothing", async () => {
    unheld("f-1");
    expect(await questions("thread.space.move", { thread: "s-1", space: "Other" }, 0)).toEqual({ titles: [ask("f-1")], ran: false });
    expect(await questions("thread.space.move", { thread: "s-1,s-3", space: "sp-b" })).toEqual({ titles: [ask("f-1")], ran: true });
    expect(guardCommand("thread.space.move", { thread: "s-1", space: "Main" }, ctx)).toBe(true);
    expect(guardCommand("thread.space.move", { thread: "s-1", space: "Nowhere" }, ctx)).toBe(true);
  });
});

describe("moving a tab", () => {
  it("asks when it leaves its pane: into another, a split, an edge, another space", async () => {
    unheld("f-1");
    for (const args of [{ tab: "f-1", pane: "p-1" }, { tab: "f-1", beside: "p-1", edge: "left" }, { tab: "f-1", edge: "right" }, { tab: "f-1", outer: "top" }, { tab: "f-1", space: "Other" }, { edge: "bottom" }] as Record<string, string>[]) {
      expect(await questions("tab.move", args), JSON.stringify(args)).toEqual({ titles: [ask("f-1")], ran: true });
    }
  });

  it("asks nothing when it stays in its pane's strip, or for another tab", () => {
    unheld("f-1");
    expect(guardCommand("tab.move", { tab: "f-1", pane: "p-2", index: "2" }, ctx)).toBe(true);
    expect(guardCommand("tab.move", { tab: "f-1", space: "Main" }, ctx)).toBe(true); // its space's focused pane is its own
    expect(guardCommand("tab.move", { tab: "f-3", pane: "p-1" }, ctx)).toBe(true);
  });

  it("asks nothing for a pane's only tab split off its own pane, which stays", async () => {
    unheld("f-u");
    expect(guardCommand("tab.move", { tab: "f-u", edge: "right" }, ctx)).toBe(true);
    expect(guardCommand("tab.move", { tab: "f-u", beside: "p-3", edge: "left" }, ctx)).toBe(true);
    expect(await questions("tab.move", { tab: "f-u", beside: "p-1", edge: "left" })).toEqual({ titles: [ask("f-u")], ran: true });
  });
});

describe("moving a pane", () => {
  it("asks when its tabs join another pane, and for the threads' linked tabs a move to another space takes along", async () => {
    unheld("f-1", "f-3");
    expect(await questions("pane.move", { pane: "p-2", into: "p-1" })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
    expect(await questions("pane.move", { pane: "p-1", space: "Other" })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
  });

  it("asks nothing when it moves whole: beside a pane, to an edge, trading places, to a space with its own tabs", () => {
    unheld("f-1");
    for (const args of [{ pane: "p-2", beside: "p-3", edge: "right" }, { pane: "p-2", outer: "left" }, { pane: "p-2", direction: "left" }, { pane: "p-2", space: "Other" }, { space: "Other" }] as Record<string, string>[]) {
      expect(guardCommand("pane.move", args, ctx), JSON.stringify(args)).toBe(true);
    }
  });
});

describe("opening a thread", () => {
  const openAs = (mode: string) => {
    useSettingsStore.setState({ snapshot: { values: { [THREADS_OPEN_AS_KEY]: mode } } as never });
  };
  const asks = (name: string, args: Record<string, string>) => guardCommand(name, args, ctx) !== true;

  it("under Panes and Single asks about every tab with such text that closes with its thread, unless the thread it names is open", async () => {
    unheld("f-1", "f-2", "f-3", "f-u");
    for (const mode of ["panes", "single"]) {
      openAs(mode);
      expect(await questions("thread.open", { thread: "s-5" }), mode).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
    }
    expect(await questions("composer.open", {}, 1)).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: false });
    expect(asks("thread.next", {})).toBe(true);
    expect(asks("thread.next", { among: "waiting" })).toBe(false); // a Needs you popup
    expect(asks("thread.open", { thread: "s-3" })).toBe(false);
  });

  it("goes by the thread of the command's tab or terminal", () => {
    openAs("panes");
    unheld("f-1");
    useTerminalsStore.setState({ byId: { a: { labels: { thread: "s-2" } }, b: { labels: { thread: "s-1" } } } as never });
    expect([asks("thread.diff", { tab: "f-c" }), asks("terminal.cycle", { tab: "f-c" }), asks("terminal.quick", { thread: "s-2" }), asks("terminal.open", { terminal: "a" })]).toEqual([true, true, true, true]);
    // s-1's tab is open (f-1, the focused tab, is s-1's); f-u belongs to no thread.
    expect([asks("thread.diff", {}), asks("terminal.quick", {}), asks("terminal.open", { terminal: "b" }), asks("terminal.cycle", { tab: "f-u" })]).toEqual([false, false, false, false]);
  });

  it("asks when a thread's tab or a pane holding one goes into another pane, which its thread then takes", () => {
    openAs("panes");
    unheld("f-1");
    expect(asks("tab.move", { tab: "t-s3", pane: "p-3" })).toBe(true);
    expect(asks("pane.move", { pane: "p-1", into: "p-3" })).toBe(true);
    expect(asks("tab.move", { tab: "t-s3", beside: "p-3", edge: "left" })).toBe(false);
    openAs("tabs");
    expect(asks("tab.move", { tab: "t-s3", pane: "p-3" })).toBe(false);
  });

  it("under Tabs asks only for a preview, about the last preview's tabs", async () => {
    await seedLayout(layoutOf([space(row("r-1", [pane("p-1", [tab("t-s1", "thread", "s-1"), tab("t-s3", "thread", "s-3", { preview: true })]), pane("p-2", [file("f-1", "s-1"), file("f-3", "s-3")])]), "p-2", { id: "sp-a", name: "Main" })], 4));
    unheld("f-1", "f-3");
    expect(await questions("thread.open", { thread: "s-5", preview: "true" })).toEqual({ titles: [ask("f-3")], ran: true });
    expect(asks("thread.open", { thread: "s-5" })).toBe(false);
    expect(asks("composer.open", {})).toBe(false);
  });
});

describe("showing an HTML file Rendered", () => {
  const html = (id: string, base: string, path: string): LayoutTabView => tab(id, "file", "", { name: `${id}.txt`, params: { base, path } });

  it("asks about its File tabs whose page holds such text, by the path or its end; Keep editing stops it", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [html("f-1", "/Users/me/repo", "site/index.html"), html("f-2", "/Users/me/repo", "other.html")]), "p-1", { id: "sp-a", name: "Main" })], 4));
    unheld("f-1", "f-2");
    for (const path of ["site/index.html", "./site/index.html", "/Users/me/repo/site/index.html", "~/repo/site/index.html"]) {
      expect(await questions("file.open", { path, look: "rendered" }), path).toEqual({ titles: [ask("f-1")], ran: true });
    }
    expect(await questions("file.open", { path: "index.html", look: "rendered" }, 0)).toEqual({ titles: [ask("f-1")], ran: false });
  });

  it("asks nothing for Source, an open without a look, or another file", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [html("f-1", "/Users/me/repo", "index.html")]), "p-1", { id: "sp-a", name: "Main" })], 4));
    unheld("f-1");
    for (const args of [{ path: "index.html", look: "source" }, { path: "index.html" }, { path: "dex.html", look: "rendered" }, { path: "/elsewhere/index.html", look: "rendered" }] as Record<string, string>[]) {
      expect(guardCommand("file.open", args, ctx), JSON.stringify(args)).toBe(true);
    }
  });
});

describe("a page's act", () => {
  it("asks what the window's own call asks, also about the tabs that tab.close and pane.close close themselves", async () => {
    unheld("f-1", "f-3");
    expect(await pageQuestions("tab.close", { tab: ["f-1"] })).toEqual({ titles: [ask("f-1")], ran: true });
    expect(await pageQuestions("tab.close", { tab: ["t-s1", "f-3"] })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
    expect(await pageQuestions("tab.close", { tab: ["f-2"], others: true })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
    expect(await pageQuestions("tab.close", { thread: "active" })).toEqual({ titles: [ask("f-1")], ran: true }); // its own thread's tab
    expect(await pageQuestions("pane.close", { pane: "p-2" })).toEqual({ titles: [ask("f-1"), ask("f-3")], ran: true });
    expect(await pageQuestions("thread.snooze", { thread: ["s-1"], at: "2h" }, 0)).toEqual({ titles: [ask("f-1")], ran: false });
    expect(await pageQuestions("tab.move", { tab: "f-3", space: "Other" })).toEqual({ titles: [ask("f-3")], ran: true });
  });

  it("asks nothing where the daemon refuses a page the user's focus as a default, nor for text Code Foundry holds", () => {
    unheld("f-1");
    for (const [name, args] of [["tab.close", {}], ["tab.close", { others: true }], ["tab.move", { pane: "p-1" }], ["pane.close", {}], ["pane.move", { into: "p-1" }], ["terminal.quick", {}]] as const) {
      expect(pageActFirst(name, JSON.stringify(args), "s-1"), name).toBe(true);
    }
    expect(pageActFirst("tab.close", JSON.stringify({ tab: ["f-3"] }), "s-1")).toBe(true);
    expect(pageActFirst("thread.snooze", JSON.stringify({ thread: ["s-1"], snoozed: false }), "s-1")).toBe(true);
    expect(pageActFirst("pr.merge", "{}", "s-1")).toBe(true);
    expect(pageActFirst("tab.close", "[]", "s-1")).toBe(true);
  });

  it("asks about an HTML file's tab shown Rendered by the path that the page gives, with its base", async () => {
    await seedLayout(layoutOf([space(pane("p-1", [tab("f-1", "file", "", { name: "f-1.txt", params: { base: "/Users/me/repo", path: "site/index.html" } })]), "p-1", { id: "sp-a", name: "Main" })], 4));
    unheld("f-1");
    expect(await pageQuestions("file.open", { path: "site/index.html", base: "/Users/me/repo", look: "rendered" })).toEqual({ titles: [ask("f-1")], ran: true });
    expect(pageActFirst("file.open", JSON.stringify({ path: "site/index.html", base: "/Users/me/other", look: "rendered" }), "")).toBe(true);
  });
});

describe("guardArgs", () => {
  it("gives a page's arguments as a command's flags: lists with commas, numbers and booleans as text, objects left out", () => {
    expect(guardArgs(JSON.stringify({ tab: ["a", "b"], others: true, index: 2, endLine: 5, quote: { file: "x" }, mixed: ["a", 1] }))).toEqual({ tab: "a,b", others: "true", index: "2", "end-line": "5" });
    expect([guardArgs("[]"), guardArgs("null"), guardArgs("{")]).toEqual([null, null, null]);
  });
});

describe("spaceByRef", () => {
  it("resolves an id, a name in any case, and a unique id suffix of four or more", async () => {
    await seedLayout(layoutOf([space(null, "", { id: "sp-a1b2c3", name: "Main" }), space(null, "", { id: "sp-zzz9", name: "Review" })], 5));
    const { useLayoutStore } = await import("./layout");
    const l = useLayoutStore.getState();
    expect([spaceByRef("sp-zzz9", l), spaceByRef("review", l), spaceByRef("b2c3", l), spaceByRef("zz9", l), spaceByRef("Nope", l)]).toEqual(["sp-zzz9", "sp-zzz9", "sp-a1b2c3", "", ""]);
  });
});

describe("startUnheldGuards", () => {
  it("its removal lets every command through", () => {
    unheld("f-1");
    stop();
    for (const [name, args] of [["thread.snooze", { thread: "s-1" }], ["tab.move", { tab: "f-1", pane: "p-1" }], ["tab.close", { tab: "t-s1" }]] as const) {
      expect(guardCommand(name, args, ctx), name).toBe(true);
    }
  });
});
