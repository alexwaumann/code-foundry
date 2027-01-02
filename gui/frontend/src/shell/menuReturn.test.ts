// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { menuClosed, menuFocused, menuWayBack } from "./menuReturn";

/** The user's last input (lib/inputModality.ts): a key or the pointer. */
const input = vi.hoisted(() => ({ keyboard: false }));
vi.mock("@/lib/inputModality", () => ({ lastInputWasKeyboard: () => input.keyboard }));

/** Elements made for a case; removed after it. */
const made: Element[] = [];
function el(html: string): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const e = holder.firstElementChild as HTMLElement;
  document.body.append(e);
  made.push(e);
  return e;
}

afterEach(() => {
  for (const e of made.splice(0)) e.remove();
  (document.activeElement as HTMLElement | null)?.blur();
  input.keyboard = false;
  vi.restoreAllMocks();
});

/** A menu as Radix draws it, gone from the document as it is when its close autofocus comes. */
function goneMenu(labelledBy?: string): HTMLElement {
  const menu = el(`<div role="menu" ${labelledBy ? `aria-labelledby="${labelledBy}"` : ""}><div role="menuitem" tabindex="-1">Logs</div></div>`);
  menu.remove();
  return menu;
}

/** A menu that took the keyboard from `from` as it opened, and is gone. */
function openedFrom(from: Element | null, labelledBy?: string): HTMLElement {
  const menu = el(`<div role="menu" ${labelledBy ? `aria-labelledby="${labelledBy}"` : ""}><div role="menuitem" tabindex="-1">Snooze</div></div>`);
  menuFocused(menu, from);
  menu.remove();
  return menu;
}

describe("a menu closing", () => {
  it("after its pick put the keyboard somewhere real (a dialog it opened): left there, Radix's hand back kept from running", () => {
    el('<button id="t-4">More</button>');
    const field = el("<input />");
    field.focus();
    expect(menuClosed(goneMenu("t-4"), false)).toBe(true);
    expect(document.activeElement).toBe(field);
  });
});

describe("a menu whose component took its close over", () => {
  it("leaving the keyboard on nothing: back to its trigger", () => {
    const trigger = el('<button id="row-more">More</button>');
    menuClosed(goneMenu("row-more"), true);
    expect(document.activeElement).toBe(trigger);
  });

  it("with no trigger (a context menu): back to what had the keyboard as it opened", () => {
    const row = el('<div tabindex="0" data-k="row"></div>');
    menuClosed(openedFrom(row), true);
    expect(document.activeElement).toBe(row);
  });

  it("its trigger gone (the row was removed): what had the keyboard as it opened", () => {
    const field = el("<input data-k='search' />");
    menuClosed(openedFrom(field, "gone-trigger"), true);
    expect(document.activeElement).toBe(field);
  });

  it("the keyboard caught by the frame of the dialog its trigger is in (the trap, as the menu went): back to its trigger", () => {
    const sheet = el('<div role="dialog" tabindex="-1"><button id="t-6">More</button></div>');
    sheet.focus();
    menuClosed(goneMenu("t-6"), true);
    expect(document.activeElement).toBe(sheet.querySelector("#t-6"));
  });

  it("not taken over, the keyboard caught the same way: Radix hands it to the trigger", () => {
    const sheet = el('<div role="dialog" tabindex="-1"><button id="t-7">More</button></div>');
    sheet.focus();
    expect(menuClosed(goneMenu("t-7"), false)).toBe(false);
  });

  it("the frame of a dialog its pick opened, or of one its trigger is not in, is somewhere real: left there", () => {
    el('<div role="dialog" tabindex="-1"><button id="t-8">More</button></div>');
    const opened = el('<div role="dialog" tabindex="-1"></div>');
    opened.focus();
    expect(menuClosed(goneMenu("t-8"), true)).toBe(true);
    expect(document.activeElement).toBe(opened);
  });

  it("where the component put the keyboard (its row): left there", () => {
    el('<button id="t-2">More</button>');
    const row = el('<div tabindex="0"></div>');
    row.focus();
    menuClosed(goneMenu("t-2"), true);
    expect(document.activeElement).toBe(row);
  });

  it("not taken over, with the keyboard on nothing: Radix hands it to the trigger", () => {
    el('<button id="t-5">More</button>');
    expect(menuClosed(goneMenu("t-5"), false)).toBe(false);
    expect(document.activeElement).toBe(document.body);
  });

  it("a ring on the trigger only for one who picked by keyboard", () => {
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    const trigger = el('<button id="t-3">More</button>');
    input.keyboard = true;
    menuClosed(goneMenu("t-3"), true);
    expect(focus.mock.contexts.at(-1)).toBe(trigger);
    expect(focus.mock.calls.at(-1)?.[0]?.focusVisible).toBe(true);
    (document.activeElement as HTMLElement).blur();
    input.keyboard = false;
    menuClosed(goneMenu("t-3"), true);
    expect(focus.mock.contexts.at(-1)).toBe(trigger);
    expect(focus.mock.calls.at(-1)?.[0]?.focusVisible).toBe(false);
  });
});

describe("what a menu notes as it opens", () => {
  it("the first focus only: focus back from its submenu, or within it, is not where the user was", () => {
    const row = el('<div tabindex="0"></div>');
    const menu = el('<div role="menu"><div role="menuitem" tabindex="-1">Snooze</div></div>');
    const sub = el('<div role="menu"><div role="menuitem" tabindex="-1">Until event</div></div>');
    menuFocused(menu, sub.firstElementChild);
    menuFocused(menu, row);
    menuFocused(menu, menu.firstElementChild);
    menu.remove();
    menuClosed(menu, true);
    expect(document.activeElement).toBe(row);
  });

  it("is forgotten as the menu closes, taken over or not: a later close hands back nothing", () => {
    const row = el('<div tabindex="0"></div>');
    const menu = openedFrom(row);
    menuClosed(menu, false);
    menuClosed(menu, true);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("menuWayBack", () => {
  it("an item, then its menu's trigger, then on up from a submenu's", () => {
    const root = el('<button id="m-root">More</button>');
    const menu = el('<div role="menu" aria-labelledby="m-root"><div role="menuitem" id="m-sub">Snooze</div></div>');
    const sub = el('<div role="menu" aria-labelledby="m-sub"><div role="menuitem">Until event</div></div>');
    const item = sub.querySelector("[role=menuitem]") as Element;
    expect(menuWayBack(item)).toEqual([item, menu.querySelector("#m-sub"), root]);
  });

  it("a context menu's item, whose menu has no trigger: itself alone", () => {
    const item = el('<div role="menu"><div role="menuitem">Snooze</div></div>').querySelector("[role=menuitem]") as Element;
    expect(menuWayBack(item)).toEqual([item]);
  });
});
