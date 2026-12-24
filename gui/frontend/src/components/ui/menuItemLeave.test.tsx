import { afterEach, describe, expect, it, vi } from "vitest";
import type * as React from "react";
import { itemLeaveWhileClosing, MENU_FOCUS_MOVED } from "./menuItemLeave";

/** A menu in `state` with one item, in the document; `extra` goes beside it. */
function leave(state: "open" | "closed", attrs: Record<string, string> = {}, extra = ""): { prevented: boolean; own: ReturnType<typeof vi.fn> } {
  document.body.innerHTML = `<div role="menu" data-state="${state}"><div role="menuitem"></div></div>${extra}`;
  const menu = document.querySelector('[role="menu"]');
  for (const [k, v] of Object.entries(attrs)) menu?.setAttribute(k, v);
  const own = vi.fn();
  const e = { currentTarget: document.querySelector('[role="menuitem"]'), preventDefault: vi.fn() };
  itemLeaveWhileClosing<HTMLElement>(own)(e as unknown as React.PointerEvent<HTMLElement>);
  return { prevented: e.preventDefault.mock.calls.length > 0, own };
}

afterEach(() => {
  document.body.innerHTML = "";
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
