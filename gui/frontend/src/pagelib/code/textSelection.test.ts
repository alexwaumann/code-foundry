import { beforeEach, describe, expect, it } from "vitest";
import { linesOfRange } from "./textSelection";

let root: ShadowRoot;
beforeEach(() => {
  root = document.createElement("div").attachShadow({ mode: "open" });
  root.innerHTML = `<div data-code><div data-gutter><div data-separator>2 lines</div>${[1, 2, 3].map((n) => `<div data-column-number="${String(n)}" data-line-index="${String(n - 1)}"><span>${String(n)}</span></div>`).join("")}</div><div data-content><div data-separator>2 lines</div>${[1, 2, 3].map((n) => `<div data-line="${String(n)}" data-line-index="${String(n - 1)}"><span>line </span><span>${String(n)}</span></div>`).join("")}</div></div>`;
});
const text = (line: number) => {
  const node = root.querySelector(`[data-line="${String(line)}"] span`)?.firstChild;
  if (!node) throw new Error("no such line");
  return node;
};
const lines = (startContainer: Node, startOffset: number, endContainer: Node, endOffset: number) => linesOfRange(root, { startContainer, startOffset, endContainer, endOffset });

describe("linesOfRange", () => {
  it("takes every line a character is selected on", () => {
    expect(lines(text(1), 2, text(3), 1)).toEqual({ start: 1, end: 3 });
    expect(lines(text(2), 0, text(2), 3)).toEqual({ start: 2, end: 2 });
  });
  it("leaves out a line the selection only reaches", () => {
    expect(lines(text(1), 0, text(2), 0)).toEqual({ start: 1, end: 1 });
  });
  it("goes by the row beside for an end over the numbers, and by the next for one over a bar", () => {
    const number = (n: number) => root.querySelector(`[data-column-number="${String(n)}"] span`)?.firstChild as Node;
    expect(lines(number(1), 1, text(3), 2)).toEqual({ start: 1, end: 3 });
    expect(lines(text(1), 2, number(3), 0)).toEqual({ start: 1, end: 2 });
    expect(lines(root.querySelector("[data-content] [data-separator]") as Node, 0, text(2), 2)).toEqual({ start: 1, end: 2 });
    expect(lines(number(1), 0, number(3), 1)).toBeNull();
  });
  it("is null with nothing selected, and outside the code", () => {
    expect(lines(text(1), 1, text(1), 1)).toBeNull();
    expect(lines(document.body, 0, text(2), 1)).toBeNull();
  });
});
