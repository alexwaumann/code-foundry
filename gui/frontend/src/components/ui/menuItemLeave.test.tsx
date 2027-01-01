import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type * as React from "react";
import { itemLeaveWhileClosing, itemMoveWhileClosing, MENU_FOCUS_MOVED } from "./menuItemLeave";

/** A menu in `state` with one item, in the document; `extra` goes beside it. */
function leave(state: "open" | "closed", attrs: Record<string, string> = {}, extra = "", handler = itemLeaveWhileClosing<HTMLElement>): { prevented: boolean; own: ReturnType<typeof vi.fn> } {
  document.body.innerHTML = `<div role="menu" data-state="${state}"><div role="menuitem"></div></div>${extra}`;
  const menu = document.querySelector('[role="menu"]');
  for (const [k, v] of Object.entries(attrs)) menu?.setAttribute(k, v);
  const own = vi.fn();
  const e = { currentTarget: document.querySelector('[role="menuitem"]'), preventDefault: vi.fn() };
  handler(own)(e as unknown as React.PointerEvent<HTMLElement>);
  return { prevented: e.preventDefault.mock.calls.length > 0, own };
}

/** The keyboard went elsewhere: the document no longer has the focus (a page under the app's dialog). */
const away = () => vi.spyOn(document, "hasFocus").mockReturnValue(false);

// jsdom's document has the focus only while an element in it has: this one has it, as the app's does.
beforeEach(() => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

describe("itemLeaveWhileClosing", () => {
  it.each([
    { name: "an open menu keeps Radix's focus", state: "open" as const, marked: false, extra: '<div role="dialog"></div>', prevented: false },
    { name: "a closing menu alone keeps it (reopened during its fade)", state: "closed" as const, marked: false, extra: "", prevented: false },
    { name: "a closing menu under a dialog skips it", state: "closed" as const, marked: false, extra: '<div role="dialog"></div>', prevented: true },
    { name: "a closing menu whose pick moved the keyboard skips it", state: "closed" as const, marked: true, extra: "", prevented: true },
    { name: "a closing menu that opened a marked field skips it", state: "closed" as const, marked: false, extra: `<input ${MENU_FOCUS_MOVED}="">`, prevented: true },
    { name: "an open menu marked from an earlier pick keeps it", state: "open" as const, marked: true, extra: "", prevented: false },
  ])("$name", ({ state, marked, extra, prevented }) => {
    const r = leave(state, marked ? { [MENU_FOCUS_MOVED]: "" } : {}, extra);
    expect(r.prevented).toBe(prevented);
    expect(r.own).toHaveBeenCalledOnce();
  });
});

// A menu in a page: the app's dialog is in another document, which has the keyboard. Radix's
// focus would take it back from that dialog.
describe("a closing menu in a document that has lost the keyboard", () => {
  it.each([
    { name: "a leave while closing skips Radix's focus", handler: itemLeaveWhileClosing<HTMLElement>, state: "closed" as const, away: true, prevented: true },
    { name: "a move while closing skips Radix's focus", handler: itemMoveWhileClosing<HTMLElement>, state: "closed" as const, away: true, prevented: true },
    { name: "a move in an open menu keeps it", handler: itemMoveWhileClosing<HTMLElement>, state: "open" as const, away: true, prevented: false },
    { name: "a move while closing with the keyboard back keeps it", handler: itemMoveWhileClosing<HTMLElement>, state: "closed" as const, away: false, prevented: false },
  ])("$name", ({ handler, state, away: gone, prevented }) => {
    if (gone) away();
    const r = leave(state, {}, "", handler);
    expect(r.prevented).toBe(prevented);
    expect(r.own).toHaveBeenCalledOnce();
  });
});
