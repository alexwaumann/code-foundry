import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useKeptSelection } from "./useKeptSelection";
import { useKeptSideways } from "./useKeptSideways";

type Point = [Node, number];
/** jsdom has no selection inside a shadow root: the two ends, where it began first, and how WebKit tells which that is. */
let selected: [began: Point, goesOn: Point] | null;
let direction: string;
const inOrder = ([a, b]: [Point, Point]): [Point, Point] => {
  const range = document.createRange();
  range.setStart(...a);
  return range.comparePoint(...b) < 0 ? [b, a] : [a, b];
};
const rangeOf = (ends: [Point, Point]) => {
  const [from, to] = inOrder(ends);
  const range = document.createRange();
  range.setStart(...from);
  range.setEnd(...to);
  return range;
};

let host: HTMLElement;
let root: ShadowRoot;
/** Draws the rows, each side's in a column, a word a piece when coloured. */
function draw(columns: string[][], coloured = false) {
  root.innerHTML = columns.map((lines) => `<div data-code><div data-content>${lines.map((line, i) => `<div data-line="${String(i + 1)}" data-line-index="${String(i)}">${line === "" ? "\n" : coloured ? line.split(/(?<= )/).map((word) => `<span>${word}</span>`).join("") : `<span>${line}</span>`}</div>`).join("")}</div></div>`).join("");
}
const point = (column: number, line: number, at: number): Point => {
  const row = root.querySelectorAll("[data-content]")[column]?.children[line];
  const texts = document.createTreeWalker(row as Node, NodeFilter.SHOW_TEXT);
  return [texts.nextNode() as Node, at];
};
function select(began: Point, goesOn: Point, told = "none") {
  selected = [began, goesOn];
  direction = told;
  document.dispatchEvent(new Event("selectionchange"));
}

beforeEach(() => {
  host = document.createElement("div");
  root = host.attachShadow({ mode: "open" });
  document.body.replaceChildren(host);
  selected = null;
  vi.spyOn(document, "getSelection").mockReturnValue({
    get direction() { return direction; },
    getComposedRanges: () => (selected ? [rangeOf(selected)] : []),
    toString: () => (selected ? rangeOf(selected).toString() : ""),
    setBaseAndExtent: (...[a, at, b, to]: [Node, number, Node, number]) => { selected = [[a, at], [b, to]]; },
    removeAllRanges: () => { selected = null; },
  } as unknown as Selection);
});

/** Where the selection began and where it goes on from: the row's text, and the place in it. */
const ends = () => selected?.map(([node, at]) => {
  const row = node.parentElement?.closest("[data-line]") as Node;
  const upTo = document.createRange();
  upTo.setStart(row, 0);
  upTo.setEnd(node, at);
  return [row.textContent, upTo.toString().length];
});
const keep = () => renderHook(() => useKeptSelection(false)).result.current;

describe("useKeptSelection", () => {
  const text = [["one two", "", "three four"], ["one two", "", "five six"]];

  it("selects the same again in the column it was made in, over an empty line", () => {
    const kept = keep();
    draw(text);
    kept(host);
    select(point(1, 0, 4), point(1, 2, 6), "forward");
    draw(text, true);
    // WebKit's ends are in no row now.
    selected = [[root, 0], [root, 0]];
    kept(host);
    expect(ends()).toEqual([["one two", 4], ["five six", 6]]);
  });

  it("keeps it in the one of several boxes that it is in, while that box shows the same", () => {
    const kept = keep();
    const other = document.createElement("div");
    other.attachShadow({ mode: "open" }).innerHTML = '<div data-code><div data-content><div data-line="1" data-line-index="0">one two</div></div></div>';
    document.body.append(other);
    draw(text);
    kept(other, undefined, "b.ts");
    kept(host, undefined, "a.ts");
    const choose = () => { select(point(1, 0, 0), point(1, 0, 3), "forward"); };
    choose();
    draw(text, true);
    selected = null;
    kept(other, undefined, "b.ts");
    expect(ends()).toBeUndefined();
    kept(host, undefined, "a.ts");
    expect(ends()).toEqual([["one two", 0], ["one two", 3]]);
    choose();
    draw(text, true);
    selected = null;
    kept(host, undefined, "c.ts");
    expect(ends()).toBeUndefined();
  });

  it("goes on from where a drag began, though WebKit does not tell", () => {
    const kept = keep();
    draw(text);
    kept(host);
    select(point(0, 2, 5), point(0, 2, 5));
    select(point(0, 2, 5), point(0, 2, 8));
    select(point(0, 2, 5), point(0, 0, 2));
    draw(text, true);
    kept(host);
    expect(ends()).toEqual([["three four", 5], ["one two", 2]]);
  });

  it("follows its lines when there is another text", () => {
    const kept = keep();
    draw(text);
    kept(host);
    select(point(0, 0, 0), point(0, 2, 5), "forward");
    draw([["new", "one two", "", "three four"]]);
    kept(host, (line) => line + 1);
    expect(ends()).toEqual([["one two", 0], ["three four", 5]]);
  });

  it("selects nothing when the lines are others", () => {
    const kept = keep();
    draw(text);
    kept(host);
    select(point(0, 0, 0), point(0, 2, 5), "forward");
    draw([["one two", "", "other text"]]);
    kept(host);
    expect(selected).toBeNull();
  });

  it("leaves a selection elsewhere alone", () => {
    const kept = keep();
    draw(text);
    kept(host);
    select(point(0, 0, 0), point(0, 2, 5), "forward");
    const other = document.body.appendChild(document.createElement("p"));
    other.textContent = "elsewhere";
    const at: Point = [other.firstChild as Node, 3];
    select(at, at);
    draw(text, true);
    kept(host);
    expect(selected).toEqual([at, at]);
  });
});

describe("useKeptSideways", () => {
  it("puts back how far a column was scrolled, and only when drawing took it", () => {
    const { result } = renderHook(() => useKeptSideways());
    draw([["one"], ["two"]]);
    result.current(host);
    const [left, right] = [...root.querySelectorAll("[data-code]")] as [Element, Element];
    const scroll = (column: Element, to: number) => { column.scrollLeft = to; column.dispatchEvent(new Event("scroll")); };
    scroll(left, 60);
    scroll(right, 30);
    left.scrollLeft = 0;
    result.current(host);
    expect([left.scrollLeft, right.scrollLeft]).toEqual([60, 30]);
    scroll(left, 0);
    result.current(host);
    expect(left.scrollLeft).toBe(0);
  });
});
