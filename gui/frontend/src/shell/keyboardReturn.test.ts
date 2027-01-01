// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { giveWayBack, noteWayBack, triggerOf, type WayBack } from "./keyboardReturn";
import { resetLayout } from "@/stores/layout";
import { resetShellView, useShellViewStore } from "@/stores/shellView";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

/** The user's last input (lib/inputModality.ts): a key or the pointer. */
const input = vi.hoisted(() => ({ keyboard: false }));
vi.mock("@/lib/inputModality", () => ({ lastInputWasKeyboard: () => input.keyboard }));

/** Elements made for a case; removed after it. */
const made: Element[] = [];
function el(html: string, parent: Element = document.body): HTMLElement {
  const holder = document.createElement("div");
  holder.innerHTML = html;
  const e = holder.firstElementChild as HTMLElement;
  parent.append(e);
  made.push(e);
  return e;
}

const request = () => useShellViewStore.getState().focusRequest;

beforeEach(async () => {
  resetShellView();
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "prs")]), "p-1")]));
  (document.activeElement as HTMLElement | null)?.blur();
});

afterEach(() => {
  for (const e of made.splice(0)) e.remove();
  resetLayout();
  input.keyboard = false;
  vi.restoreAllMocks();
});

/** A way back to `to`, as a dialog notes it. */
const wayTo = (...to: Element[]): WayBack => ({ to, keyboard: false, given: false });

/** The options of the last focus() on each element, read as `optionsOf(el)`. */
function focusCalls(): (el: Element) => FocusOptions | undefined {
  const spy = vi.spyOn(HTMLElement.prototype, "focus");
  return (el) => {
    const i = spy.mock.contexts.lastIndexOf(el);
    return i < 0 ? undefined : spy.mock.calls[i]?.[0];
  };
}

describe("giveWayBack", () => {
  type Case = { name: string; to: () => Element[]; setup?: () => void; want: "to" | "pane" | "other" | "kept" };
  const cases: Case[] = [
    { name: "a connected element takes it back", to: () => [el("<input data-k='to' />")], want: "to" },
    { name: "a disconnected element: the focused pane", to: () => [document.createElement("input")], want: "pane" },
    { name: "the body: the focused pane", to: () => [document.body], want: "pane" },
    { name: "nothing noted: the focused pane", to: () => [], want: "pane" },
    { name: "a disabled button (a confirmed merge): the focused pane", to: () => [el("<button disabled>Merge</button>")], want: "pane" },
    { name: "gone, then one still there: that one", to: () => [document.createElement("input"), el("<input data-k='to' />")], want: "to" },
    { name: "in a dialog on its way out: passed over", to: () => [el("<input />", el('<div role="dialog" data-state="closed"></div>'))], want: "pane" },
    { name: "in a menu on its way out: passed over", to: () => [el("<button />", el('<div role="menu" data-state="closed"></div>'))], want: "pane" },
    {
      name: "the keyboard moved somewhere real already: left there",
      to: () => [el("<input />")],
      setup: () => {
        el("<input data-k='kept' />").focus();
      },
      want: "kept",
    },
    {
      name: "opened over another modal: back inside it",
      to: () => [el("<input data-k='to' />", el('<div role="dialog" data-state="open"></div>'))],
      want: "to",
    },
    {
      name: "nothing of it left while another modal is open: into that modal, not the pane under it",
      to: () => [el("<input />")],
      setup: () => {
        el('<div role="dialog" data-state="open" data-k="other" tabindex="-1"></div>');
      },
      want: "other",
    },
  ];
  it.each(cases)("$name", ({ to: makeTo, setup, want }) => {
    const to = makeTo();
    setup?.();
    const before = document.activeElement;
    giveWayBack(wayTo(...to), null);
    const seq = request().seq;
    if (want === "to") expect(document.activeElement).toBe(to.at(-1));
    if (want === "pane") expect(request()).toEqual({ paneId: "p-1", seq: 1 });
    else expect(seq).toBe(0);
    if (want === "other") expect((document.activeElement as HTMLElement).dataset.k).toBe("other");
    if (want === "kept") expect(document.activeElement).toBe(before);
  });

  it("in a space with no pane: into the composer it draws as one (a request for pane \"\")", async () => {
    await seedLayout(layoutOf([space(null, "")]));
    giveWayBack(wayTo(), null);
    expect(request()).toEqual({ paneId: "", seq: 1 });
  });

  it.each([
    { came: "by keyboard", keyboard: true },
    { came: "with the pointer", keyboard: false },
  ])("a ring where it goes back only for one who came by keyboard: $came", ({ keyboard }) => {
    const optionsOf = focusCalls();
    const to = el("<input />");
    giveWayBack({ to: [to], keyboard, given: false }, null);
    expect(document.activeElement).toBe(to);
    expect(optionsOf(to)?.focusVisible).toBe(keyboard);
  });

  it("the keyboard still inside the closing dialog is in no real place", () => {
    const content = el('<div role="dialog" data-state="closed"><button>Close</button></div>');
    content.querySelector("button")?.focus();
    const to = el("<input />");
    giveWayBack(wayTo(to), content);
    expect(document.activeElement).toBe(to);
  });

  it("a pane's body that takes the keyboard no more asks its pane", () => {
    const body = el('<div data-testid="shell-pane" data-pane-id="p-2"><div data-k="body"></div></div>').querySelector("div");
    giveWayBack(wayTo(body as Element), null);
    expect(request()).toEqual({ paneId: "p-2", seq: 1 });
  });

  it("hands it back once", () => {
    const first = el("<input />");
    const way = wayTo(first);
    giveWayBack(way, null);
    el("<input />").focus();
    (document.activeElement as HTMLElement).blur();
    giveWayBack(way, null);
    expect(way.given).toBe(true);
    expect(document.activeElement).toBe(document.body);
  });
});

describe("noteWayBack", () => {
  const content = () => el('<div role="dialog" data-state="open"></div>');

  it("what has the keyboard, and nothing behind it outside menus and dialogs", () => {
    const field = el("<input />");
    field.focus();
    expect(noteWayBack(content()).to).toEqual([field]);
  });

  it("nothing when nothing has it", () => {
    expect(noteWayBack(content()).to).toEqual([]);
  });

  it("from what had the keyboard before a field in the dialog took it as it mounted (the focus event's relatedTarget)", () => {
    const list = el('<div tabindex="0" data-k="list"></div>');
    const dialog = content();
    el("<input />", dialog).focus();
    expect(noteWayBack(dialog, list).to).toEqual([list]);
    expect(noteWayBack(content(), null).to).toEqual([]);
  });

  it("how the user came: by keyboard or with the pointer", () => {
    el("<input />").focus();
    expect(noteWayBack(content()).keyboard).toBe(false);
    input.keyboard = true;
    expect(noteWayBack(content()).keyboard).toBe(true);
  });

  it("a menu item: then the menu's trigger, and from a submenu on to the trigger of the menu above", () => {
    const trigger = el('<button id="m-t">Menu</button>');
    const menu = el('<div role="menu" aria-labelledby="m-t"><div role="menuitem" id="s-t" tabindex="-1">More</div></div>');
    const sub = el('<div role="menu" aria-labelledby="s-t"><div role="menuitem" tabindex="-1">Pick a date</div></div>');
    const item = sub.querySelector<HTMLElement>("[role=menuitem]");
    item?.focus();
    expect(noteWayBack(content()).to).toEqual([item, menu.querySelector("#s-t"), trigger]);
  });

  it("in a dialog: that dialog, then where it goes back to", () => {
    const prompt = el("<textarea></textarea>");
    prompt.focus();
    const palette = content();
    noteWayBack(palette);
    const row = el('<input data-k="row" />', palette);
    row.focus();
    expect(noteWayBack(content()).to).toEqual([row, palette, prompt]);
  });
});

describe("triggerOf", () => {
  it("the Dialog.Trigger that controls the open content by its id", () => {
    const c = el('<div role="dialog" id="d-1"></div>');
    expect(triggerOf(c)).toBeNull();
    el('<button aria-controls="d-2">Other</button>');
    const t = el('<button aria-controls="d-1">Open</button>');
    expect(triggerOf(c)).toBe(t);
  });
});
