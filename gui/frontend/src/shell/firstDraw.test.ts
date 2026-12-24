import { afterEach, describe, expect, it } from "vitest";
import type { LayoutView } from "@/api/layout";
import { applyLayoutEvent, resetLayout } from "@/stores/layout";
import { requestPaneFocus, resetShellView, useShellViewStore } from "@/stores/shellView";
import { layoutOf, pane, row, space, tab } from "@/test/shellLayout";
import "./firstDraw";

function snapshot(l: LayoutView): void {
  applyLayoutEvent({ kind: "snapshot", rev: l.rev, layout: l, clientId: "" });
}

const mode = () => useShellViewStore.getState().mode;
const request = () => useShellViewStore.getState().focusRequest;
const twoPanes = (rev = 4, focus = "p-2"): LayoutView =>
  layoutOf([space(row("r", [pane("p-1", [tab("t-1", "prs")]), pane("p-2", [tab("t-2", "compose")])]), focus)], rev);

afterEach(() => {
  resetLayout();
  resetShellView();
  document.body.replaceChildren();
});

describe("the window's first draw", () => {
  it("comes with the daemon's layout, a new home's (rev 0, nothing open) too", () => {
    expect(mode()).toBe("waiting");
    snapshot(layoutOf([space(null, "")], 0));
    expect(mode()).toBe("shell");
    // No pane to give the keyboard to: the empty space's composer takes it itself.
    expect(request().seq).toBe(0);
  });

  it("asks the current space's focused pane to take the keyboard once, and not again on a later snapshot", () => {
    snapshot(twoPanes());
    expect(request()).toEqual({ paneId: "p-2", seq: 1 });
    snapshot(twoPanes(5, "p-1"));
    expect(request()).toEqual({ paneId: "p-2", seq: 1 });
  });

  /** Puts an element in the document for the case; removed after it. */
  const add = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.body.firstElementChild as HTMLElement;
  };

  it.each([
    ["an input has the keyboard", () => { add("<input />").focus(); }],
    ["a dialog is open", () => { add('<div role="dialog" data-state="open"></div>'); }],
    ["an alert dialog is open", () => { add('<div role="alertdialog" data-state="open"></div>'); }],
    ["an earlier request is waiting (a CLI focus intent)", () => { requestPaneFocus("p-1"); }],
  ] as const)("leaves the keyboard where it is when %s", (_when, setup) => {
    setup();
    const was = request();
    snapshot(twoPanes());
    expect(mode()).toBe("shell");
    expect(request()).toEqual(was);
  });
});
