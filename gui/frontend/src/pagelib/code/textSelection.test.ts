import { beforeEach, describe, expect, it } from "vitest";
import { linesOfRange } from "./textSelection";

let root: ShadowRoot;
beforeEach(() => {
  root = document.createElement("div").attachShadow({ mode: "open" });
  root.innerHTML = `<div>${[1, 2, 3].map((n) => `<div data-line="${String(n)}"><span>line </span><span>${String(n)}</span></div>`).join("")}</div>`;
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
  it("is null with nothing selected, and outside the code", () => {
    expect(lines(text(1), 1, text(1), 1)).toBeNull();
    expect(lines(document.body, 0, text(2), 1)).toBeNull();
  });
});
