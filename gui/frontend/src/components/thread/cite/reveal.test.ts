import { describe, expect, it } from "vitest";
import { paneBox, visibleTop } from "./reveal";

const rect = (left: number, top: number, width: number, height: number) => DOMRect.fromRect({ x: left, y: top, width, height });

function at(el: Element, r: DOMRect): void {
  el.getBoundingClientRect = () => r;
}

/** A thread body with its list (top at 100) and, optionally, the find bar (x 600-908, y 112-150). */
function body(withBar: boolean): { pane: HTMLElement; scroller: HTMLElement } {
  const pane = document.createElement("div");
  const scroller = document.createElement("div");
  at(scroller, rect(0, 100, 1000, 800));
  pane.append(scroller);
  if (withBar) {
    const bar = document.createElement("div");
    bar.dataset.testid = "thread-find";
    at(bar, rect(600, 112, 308, 38));
    pane.append(bar);
  }
  return { pane, scroller };
}

describe("visibleTop", () => {
  it("is the list's top without the find bar", () => {
    const { pane, scroller } = body(false);
    expect(visibleTop(pane, scroller, [rect(40, 120, 700, 20)])).toBe(100);
  });

  it("is below the find bar for lines under it (the card closed: the bar lies over the text)", () => {
    const { pane, scroller } = body(true);
    expect(visibleTop(pane, scroller, [rect(40, 120, 700, 20)])).toBe(150);
  });

  it("is the list's top for lines beside the bar (an inline card: the bar is over the card's column)", () => {
    const { pane, scroller } = body(true);
    expect(visibleTop(pane, scroller, [rect(40, 120, 500, 20)])).toBe(100);
  });
});

/** A thread body (x 0-1000) with the inline card's aside as its child (x 668-988), or nested deeper (a floating card's content elsewhere). */
function cardIn(where: "body" | "nested"): HTMLElement {
  const pane = document.createElement("div");
  at(pane, rect(0, 100, 1000, 800));
  const aside = document.createElement("aside");
  aside.dataset.testid = "thread-info";
  const card = document.createElement("div");
  card.dataset.testid = "thread-info-card";
  at(card, rect(668, 112, 320, 300));
  aside.append(card);
  if (where === "body") pane.append(aside);
  else {
    const other = document.createElement("div");
    other.append(aside);
    pane.append(other);
  }
  return pane;
}

describe("paneBox", () => {
  it("is the body left of the inline card, the body's own child beside the list's scroller", () => {
    const b = paneBox(cardIn("body"));
    expect({ x: b.x, y: b.y, width: b.width, height: b.height }).toEqual({ x: 0, y: 100, width: 668, height: 800 });
  });
  it("is the whole body without a card of its own", () => {
    const b = paneBox(cardIn("nested"));
    expect(b.width).toBe(1000);
    const empty = document.createElement("div");
    at(empty, rect(0, 100, 1000, 800));
    expect(paneBox(empty).width).toBe(1000);
  });
});
