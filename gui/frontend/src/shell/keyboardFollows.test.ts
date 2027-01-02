import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { LayoutEventView, LayoutNodeView, LayoutTabView, LayoutView } from "@/api/layout";
import { applyLayoutEvent, resetLayout } from "@/stores/layout";
import { addPageDialog, usePageDialogsStore } from "@/stores/pageDialogs";
import { resetShellView, takeFocusRequest, useShellViewStore } from "@/stores/shellView";
import { useUiStore } from "@/stores/ui";
import { shellBodyDomId } from "./domIds";
import { pageTellsKeyboard, resetKeyboardAt } from "./keyboardAt";
import { followKeyboard, keyboardHeld, keyboardInTabKey, resetKeyboardFollows } from "./keyboardFollows";

const tab = (id: string, kind: string, thread = ""): LayoutTabView => ({ id, kind, thread, key: `${kind}:${id}`, params: {}, title: "", name: "", preview: false });
const pane = (id: string, tabs: LayoutTabView[], active = tabs[0]?.id ?? ""): LayoutNodeView => ({ t: "pane", id, tabs, active });

// Main: the Projects page in p-a, a thread in p-b.
function layout(focus: string): LayoutView {
  return {
    rev: 1,
    currentSpaceId: "sp-a",
    defaultSpaceId: "sp-a",
    threads: [],
    newer: [],
    spaces: [{ id: "sp-a", name: "Main", root: { t: "split", id: "s-r", dir: "row", kids: [pane("p-a", [tab("t-p", "projects")]), pane("p-b", [tab("t-t", "thread", "th-1")])], sizes: [0.5, 0.5] }, focus, mru: [], drafts: [] }],
  };
}

/** The delta of a commit that moved the focus to p-b, naming `keyboardTab` (LayoutEvent.keyboard_tab). */
function moved(keyboardTab: string, rev = 2): Extract<LayoutEventView, { kind: "delta" }> {
  const l = layout("p-b");
  return { kind: "delta", rev, clientId: "", keyboardTab, delta: { spaces: l.spaces, removedSpaceIds: [], spaceOrder: ["sp-a"], currentSpaceId: "sp-a", defaultSpaceId: "sp-a", threads: [], removedThreadIds: [] } };
}

/**
 * A commit that left the focus in p-a, naming `keyboardTab`: the Projects tab's params changed
 * (`tabs` the pane's tabs after it, the first active).
 */
function stayed(keyboardTab: string, tabs: LayoutTabView[] = [{ ...tab("t-p", "projects"), params: { project: "repo-cf" } }], rev = 2): Extract<LayoutEventView, { kind: "delta" }> {
  const l = layout("p-a");
  const space = l.spaces[0];
  if (space?.root?.t !== "split") throw new Error("layout");
  const root = { ...space.root, kids: [pane("p-a", tabs), ...space.root.kids.slice(1)] };
  return { kind: "delta", rev, clientId: "", keyboardTab, delta: { spaces: [{ ...space, root }], removedSpaceIds: [], spaceOrder: ["sp-a"], currentSpaceId: "sp-a", defaultSpaceId: "sp-a", threads: [], removedThreadIds: [] } };
}

/** As stores/events.ts does: the keyboard follows a delta applied as it arrived, unless it was in the tab before and the tab shows the same. */
function arrive(ev: LayoutEventView): void {
  const kept = ev.kind === "delta" ? keyboardInTabKey(ev.keyboardTab) : "";
  if (applyLayoutEvent(ev) && ev.kind === "delta") followKeyboard(ev, kept);
}

/** The body of pane `id` as PaneView draws it, with a field in it (`field`). */
function body(id: string): { body: HTMLElement; field: HTMLInputElement } {
  const el = document.createElement("div");
  el.id = shellBodyDomId(id);
  el.setAttribute("role", "tabpanel");
  const field = document.createElement("input");
  el.append(field);
  document.body.append(el);
  return { body: el, field };
}

const request = () => useShellViewStore.getState().focusRequest;

beforeEach(() => {
  resetLayout();
  resetShellView();
  resetKeyboardFollows();
  applyLayoutEvent({ kind: "snapshot", rev: 1, layout: layout("p-a"), clientId: "" });
});

afterEach(() => {
  useUiStore.setState({ palette: { open: false, query: "", commandName: null, page: "commands", returnTo: "content" }, renamingThreadId: null });
  usePageDialogsStore.setState({ list: [] });
  resetKeyboardAt();
  document.body.innerHTML = "";
});

describe("the keyboard follows a focus moved from outside the window", () => {
  it("into the pane of the tab a call that took the focus named", () => {
    arrive(moved("t-t"));
    expect(request().paneId).toBe("p-b");
    expect(request().outside).toBeTypeOf("number");
  });

  it("not for a focus that moved by itself (the commit names no tab)", () => {
    arrive(moved(""));
    expect(request().seq).toBe(0);
  });

  it("not when the tab is no longer the focused pane's active one", () => {
    arrive(moved("t-p"));
    expect(request().seq).toBe(0);
  });

  it("not for a delta replayed or skipped: only one applied as it arrives", () => {
    arrive(moved("t-t", 2));
    const seq = request().seq;
    // The same rev again (a reconnect's replay) is skipped.
    arrive(moved("t-t", 2));
    expect(request().seq).toBe(seq);
    // A gap: held for a resync, not followed.
    arrive(moved("t-t", 9));
    expect(request().seq).toBe(seq);
  });

  it("not on a snapshot", () => {
    arrive({ kind: "snapshot", rev: 5, layout: layout("p-b"), clientId: "" });
    expect(request().seq).toBe(0);
  });

  it("served only while the user has pressed nothing since: typing on where they were overtakes it", () => {
    arrive(moved("t-t"));
    const seq = request().seq;
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
    expect(takeFocusRequest(seq, "open")).toBe(false);
  });

  it("served when nothing was pressed", () => {
    arrive(moved("t-t"));
    expect(takeFocusRequest(request().seq, "open")).toBe(true);
  });
});

describe("a commit for the tab that had the focus before it", () => {
  it("moves no keyboard while the keyboard is in that tab's body: only its params changed", () => {
    body("p-a").field.focus();
    arrive(stayed("t-p"));
    expect(request().seq).toBe(0);
  });

  it("nor while its page has it, in a web view of its own that the shell's focus does not show", () => {
    const slot = document.createElement("div");
    body("p-a").body.append(slot);
    pageTellsKeyboard(slot, () => true);
    arrive(stayed("t-p"));
    expect(request().seq).toBe(0);
  });

  it("moves it in when the keyboard is elsewhere", () => {
    body("p-a");
    const elsewhere = document.createElement("input");
    document.body.append(elsewhere);
    elsewhere.focus();
    arrive(stayed("t-p"));
    expect(request().paneId).toBe("p-a");
  });

  it("moves it into the same tab when that shows something else now: a thread's tab that took another thread", () => {
    const thread = (id: string) => ({ ...tab("t-p", "thread", id), key: `thread:${id}` });
    arrive(stayed("", [thread("s-1")]));
    body("p-a").field.focus();
    arrive(stayed("t-p", [thread("s-2")], 3));
    expect(request().paneId).toBe("p-a");
  });

  it("moves it into another tab of the same pane, though the keyboard was in that pane's body", () => {
    body("p-a").field.focus();
    arrive(stayed("t-q", [tab("t-q", "prs"), tab("t-p", "projects")]));
    expect(request().paneId).toBe("p-a");
  });
});

describe("what holds the keyboard where it is", () => {
  const cases: [string, () => void][] = [
    ["a composition in an input method", () => window.dispatchEvent(new CompositionEvent("compositionstart"))],
    ["the palette", () => useUiStore.setState((s) => ({ palette: { ...s.palette, open: true } }))],
    ["a sidebar rename", () => useUiStore.setState({ renamingThreadId: "th-1" })],
    [
      "a dialog",
      () => {
        document.body.innerHTML = '<div data-slot="dialog-content" data-state="open" role="dialog"></div>';
      },
    ],
    [
      "a page's dialog",
      () => {
        addPageDialog({ id: "d:k", docId: "d", key: "k", opened: true, drawn: true, inPane: false, native: () => {}, request: () => {} });
      },
    ],
    [
      "the sidebar",
      () => {
        document.body.innerHTML = '<aside data-testid="sidebar"><button id="row">Row</button></aside>';
        document.getElementById("row")?.focus();
      },
    ],
  ];
  for (const [name, hold] of cases) {
    it(name, () => {
      hold();
      expect(keyboardHeld()).not.toBeNull();
      arrive(moved("t-t"));
      expect(request().seq).toBe(0);
    });
  }

  it("a composition that ended holds nothing", () => {
    window.dispatchEvent(new CompositionEvent("compositionstart"));
    window.dispatchEvent(new CompositionEvent("compositionend"));
    expect(keyboardHeld()).toBeNull();
  });
});
