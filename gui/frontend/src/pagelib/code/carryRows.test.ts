// @vitest-environment node
import { describe, expect, it } from "vitest";
import { carryRows, type Row } from "./carryRows";

const row = (text: string, at: number): Row => ({ type: "element", tagName: "div", properties: { "data-line": at + 1, "data-line-index": at }, children: [{ type: "element", tagName: "span", properties: { style: "color:red" }, children: [{ type: "text", value: text || "\n" }] }] });
const rowsOf = (text: string) => text.split(/\r\n|\n/).map(row);
interface Node { value?: string; children?: Node[] }
const textOf = (node: Node): string => node.value ?? (node.children ?? []).map(textOf).join("");
const coloured = (r: Row) => JSON.stringify(r).includes("color:red");

describe("carryRows", () => {
  it.each([
    ["one line", "a\nb\nc\nd", "a\nB\nc\nd", [2]],
    ["a line more", "a\nb\nc", "a\nnew\nb\nc", [2]],
    ["lines that go", "a\nb\nc\nd", "a\nd", []],
    ["the end", "a\nb", "a\nb\nc\n", [3, 4]],
    ["the start", "a\nb", "x\na\nb", [1]],
    ["a line twice in a row", "a\na\nb", "a\na\na\nb", [3]],
    ["two lines far apart, and one moved", "a\nb\nc\nd\ne", "A\nb\nd\nc\nE", [1, 5]],
    ["all of it", "a\nb", "x\ny\nz", [1, 2, 3]],
    ["nothing left", "a\nb", "", [1]],
    ["nothing before", "", "a\nb", [1, 2]],
    ["Windows line breaks", "a\r\nb\r\nc", "a\r\nX\r\nc", [2]],
  ])("keeps the colours of the lines that are the same: %s", (_name, before, after, plain) => {
    const old = rowsOf(before);
    const kept = structuredClone(old);
    const rows = carryRows(old, before, after);
    expect(rows.map(textOf).map((t) => t.replace("\n", ""))).toEqual(after.split(/\r\n|\n/));
    expect(rows.flatMap((r, i) => (coloured(r) ? [] : [i + 1]))).toEqual(plain);
    expect(rows.map((r) => (r as { properties: Record<string, unknown> }).properties)).toMatchObject(rows.map((_, i) => ({ "data-line": i + 1, "data-line-index": i })));
    // What is on screen still has the old ones.
    expect(old).toEqual(kept);
  });
});
