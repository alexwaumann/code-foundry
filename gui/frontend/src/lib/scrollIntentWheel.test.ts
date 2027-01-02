import { afterEach, describe, expect, it } from "vitest";
import { wheelLeavesBottom, wheelMovesListUp, wheelPixels } from "./scrollIntent";

/** A scroller `height` tall over `content`, scrolled to `top`: jsdom lays nothing out, so its sizes are given. */
function scroller(el: HTMLElement, { content, height, top, overscroll = "" }: { content: number; height: number; top: number; overscroll?: string }): HTMLElement {
  el.style.overflowY = "auto";
  if (overscroll) el.style.setProperty("overscroll-behavior-y", overscroll);
  Object.defineProperty(el, "scrollHeight", { value: content });
  Object.defineProperty(el, "clientHeight", { value: height });
  el.scrollTop = top;
  return el;
}

describe("wheelMovesListUp", () => {
  afterEach(() => {
    document.body.replaceChildren();
  });
  const build = () => {
    const list = document.createElement("div");
    const box = document.createElement("div");
    const row = document.createElement("p");
    box.append(row);
    list.append(box);
    document.body.append(list);
    return { list, box, row };
  };

  it("moves the list when nothing inside it takes the wheel, and not at its top", () => {
    const { list, row } = build();
    scroller(list, { content: 5000, height: 600, top: 4400 });
    expect(wheelMovesListUp(row, list)).toBe(true);
    list.scrollTop = 0;
    expect(wheelMovesListUp(row, list)).toBe(false);
  });

  it("a scroller inside that is scrolled down some moves first; one at its top passes the wheel on, unless it keeps it", () => {
    const { list, box, row } = build();
    scroller(list, { content: 5000, height: 600, top: 4400 });
    scroller(box, { content: 800, height: 200, top: 100 });
    expect(wheelMovesListUp(row, list)).toBe(false);
    box.scrollTop = 0;
    expect(wheelMovesListUp(row, list)).toBe(true);
    box.style.setProperty("overscroll-behavior-y", "contain");
    expect(wheelMovesListUp(row, list)).toBe(false);
  });

  it("a box that clips but cannot scroll, or has nothing to scroll, is not a scroller", () => {
    const { list, box, row } = build();
    scroller(list, { content: 5000, height: 600, top: 4400 });
    scroller(box, { content: 200, height: 200, top: 0, overscroll: "contain" });
    expect(wheelMovesListUp(row, list)).toBe(true);
  });
});

describe("wheelPixels", () => {
  it.each([
    { mode: 0, want: -120 },
    { mode: 1, want: -1920 },
    { mode: 2, want: -72000 },
  ])("deltaMode $mode", ({ mode, want }) => {
    expect(wheelPixels(-120, mode, 600)).toBe(want);
  });
});

describe("wheelLeavesBottom", () => {
  // A list pinned at its bottom: 5000 tall, 600 shown, the slack 48.
  const at = (top: number, dy: number) => wheelLeavesBottom({ top, height: 5000, client: 600, dy, slack: 48 });
  it.each([
    { name: "a wheel up out of the slack", top: 4400, dy: -120, want: true },
    { name: "a trackpad's nudge that stays in the slack", top: 4400, dy: -6, want: false },
    { name: "a nudge from a little above the bottom, still in the slack", top: 4380, dy: -20, want: false },
    { name: "down", top: 4400, dy: 120, want: false },
    { name: "none", top: 4400, dy: 0, want: false },
    { name: "up past the top, from a short way down", top: 30, dy: -900, want: true },
  ])("$name", ({ top, dy, want }) => {
    expect(at(top, dy)).toBe(want);
  });
});
