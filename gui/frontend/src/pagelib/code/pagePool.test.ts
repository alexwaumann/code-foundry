import { describe, expect, it } from "vitest";
import { cutLongLines } from "./pagePool";

type Row = Parameters<typeof cutLongLines>[0][number];
interface Node { value?: string; children?: Node[] }
const row = (text: string): Row => ({ type: "element", tagName: "div", properties: {}, children: [{ type: "element", tagName: "span", properties: {}, children: [{ type: "text", value: text }] }] });
const pieces = (r: Row) => ((r as Node).children?.[0]?.children ?? []).map((n) => n.value ?? n.children?.[0]?.value ?? "");

describe("cutLongLines", () => {
  it("cuts only a line too long to draw whole, and loses none of it", () => {
    const text = "é🙂x".repeat(20_000);
    const rows = [undefined, row("short"), row(text)];
    cutLongLines(rows);
    expect(pieces(rows[1])).toEqual(["short"]);
    const cut = pieces(rows[2]);
    expect(cut.length).toBeGreaterThan(50);
    expect(cut.join("")).toBe(text);
    // No piece starts or ends with half a character.
    for (const piece of cut) expect(() => encodeURIComponent(piece)).not.toThrow();
  });
});
