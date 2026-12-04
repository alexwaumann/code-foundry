// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderHook } from "@testing-library/react";
import { returnKeyboard, useKeyboardReturn } from "./keyboardReturn";
import { resetLayout } from "@/stores/layout";
import { resetShellView, useShellViewStore } from "@/stores/shellView";
import { layoutOf, pane, seedLayout, space, tab } from "@/test/shellLayout";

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

/** A closing dialog's onCloseAutoFocus event: cancelable. */
const closeEvent = (): Event => new CustomEvent("focusScope.autoFocusOnUnmount", { cancelable: true });

const request = () => useShellViewStore.getState().focusRequest;

beforeEach(async () => {
  resetShellView();
  await seedLayout(layoutOf([space(pane("p-1", [tab("t-1", "prs")]), "p-1")]));
  (document.activeElement as HTMLElement | null)?.blur();
});

afterEach(() => {
  for (const e of made.splice(0)) e.remove();
  resetLayout();
});

describe("returnKeyboard", () => {
  type Case = { name: string; to: () => Element | null; setup?: () => void; prevented?: boolean; want: "to" | "pane" | "none" | "kept" };
  const cases: Case[] = [
    { name: "a connected element takes it back", to: () => el("<input data-k='to' />"), want: "to" },
    { name: "a disconnected element: the focused pane", to: () => document.createElement("input"), want: "pane" },
    { name: "the body: the focused pane", to: () => document.body, want: "pane" },
    { name: "nothing remembered: the focused pane", to: () => null, want: "pane" },
    { name: "a disabled button (a confirmed merge): the focused pane", to: () => el("<button disabled>Merge</button>"), want: "pane" },
    { name: "already prevented: nothing", to: () => el("<input />"), prevented: true, want: "none" },
    {
      name: "the keyboard moved somewhere real already: left there",
      to: () => el("<input />"),
      setup: () => {
        el("<input data-k='kept' />").focus();
      },
      want: "kept",
    },
    {
      name: "opened over another modal: back inside it",
      to: () => el("<input data-k='to' />", el('<div role="dialog" data-state="open"></div>')),
      want: "to",
    },
    {
      name: "another modal opened over the closing one: not taken from it",
      to: () => el("<input />"),
      setup: () => {
        el('<div role="dialog" data-state="open"></div>');
      },
      want: "none",
    },
  ];
  it.each(cases)("$name", ({ to: makeTo, setup, prevented, want }) => {
    const to = makeTo();
    setup?.();
    const before = document.activeElement;
    const e = closeEvent();
    if (prevented) e.preventDefault();
    returnKeyboard(e, to, null);
    expect(e.defaultPrevented).toBe(true);
    const seq = request().seq;
    if (want === "to") expect(document.activeElement).toBe(to);
    if (want === "pane") expect(request()).toEqual({ paneId: "p-1", seq: 1 });
    else expect(seq).toBe(0);
    if (want === "none" || want === "kept") expect(document.activeElement).toBe(before);
  });

  it("takes the closing dialog from the event: the keyboard still inside it is not 'somewhere real'", () => {
    const content = el('<div role="dialog" data-state="open"><button>Close</button></div>');
    content.querySelector("button")?.focus();
    const to = el("<input />");
    content.addEventListener("focusScope.autoFocusOnUnmount", (ev) => {
      returnKeyboard(ev, to);
    });
    content.dispatchEvent(closeEvent());
    expect(document.activeElement).toBe(to);
  });
});

describe("useKeyboardReturn", () => {
  it("keeps what had the keyboard at the first open while the dialog shows, then forgets it", () => {
    const { result } = renderHook(() => useKeyboardReturn());
    const first = el("<input />");
    const second = el("<input />");
    first.focus();
    result.current.remember();
    second.focus();
    // A second open while it shows (openHelp on another tab) keeps the first.
    result.current.remember();
    (document.activeElement as HTMLElement | null)?.blur();
    result.current.onCloseAutoFocus(closeEvent());
    expect(document.activeElement).toBe(first);
    // The next open remembers afresh.
    second.focus();
    result.current.remember();
    (document.activeElement as HTMLElement | null)?.blur();
    result.current.onCloseAutoFocus(closeEvent());
    expect(document.activeElement).toBe(second);
  });
});
