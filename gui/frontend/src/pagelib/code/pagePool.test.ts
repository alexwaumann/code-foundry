import { describe, expect, it, vi } from "vitest";
import { wanted } from "./highlightSlices";
import { codeFile, coloursFrom, cutLongLines, highlighted, pool, recolour, show } from "./pagePool";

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

describe("the files a page has shown", () => {
  const settled = () => Promise.resolve();

  it("are the same files on a return, so that their colours are", async () => {
    const a = codeFile("a.ts", "let a", "typescript");
    show(a)();
    await settled();
    expect(codeFile("a.ts", "let a", "typescript")).toBe(a);
    // Another view of the same text has a file of its own.
    expect(codeFile("a.ts", "let a", "typescript")).not.toBe(a);
    show(a)();
    for (const other of [codeFile("a.ts", "let b", "typescript"), codeFile("b.ts", "let a", "typescript"), codeFile("a.ts", "let a", undefined)]) {
      expect(other.cacheKey).not.toBe(a.cacheKey);
    }
  });

  it("lose their colours once they are too large together, the first left first", async () => {
    const evict = vi.spyOn(pool, "evictFileFromCache").mockReturnValue(true);
    const files = ["a", "b", "c"].map((name) => codeFile(name, name.repeat(200_000), undefined));
    for (const file of files) show(file)();
    await settled();
    expect(evict.mock.calls.at(-1)).toEqual([files[0]?.cacheKey]);
    expect(codeFile("a", "a".repeat(200_000), undefined)).not.toBe(files[0]);
    expect(codeFile("c", "c".repeat(200_000), undefined)).toBe(files[2]);
    evict.mockRestore();
  });

  it("keep them as long as one view shows the file, also from one step to the next", async () => {
    const evict = vi.spyOn(pool, "evictFileFromCache").mockReturnValue(true);
    const large = codeFile("large", "x".repeat(600_000), undefined);
    const [first, second] = [show(large), show(large)];
    first();
    await settled();
    expect(evict).not.toHaveBeenCalledWith(large.cacheKey);
    // As a changed text does when it takes the old one's place.
    second();
    const last = show(large);
    await settled();
    expect(evict).not.toHaveBeenCalledWith(large.cacheKey);
    last();
    await settled();
    expect(evict).toHaveBeenCalledWith(large.cacheKey);
    evict.mockRestore();
  });

  it("come back in their own colours, not in those that they borrowed from a text before", async () => {
    const colours = (file: ReturnType<typeof codeFile>) => JSON.stringify(pool.getFileResultCache(file)?.result.code.map((row) => (row.type === "element" ? row.children : [])));
    const highlight = async (file: ReturnType<typeof codeFile>) => {
      wanted.add(file);
      await highlighted(file);
      wanted.delete(file);
    };
    await pool.initialize();
    const one = codeFile("c.ts", "let a = 1;\nlet b = 2;", "typescript");
    const leaveOne = show(one);
    await highlight(one);
    // A line more, which is plain at first.
    const text = "let a = 1;\nlet b = 2;\nlet c = 3;";
    const next = codeFile("c.ts", text, "typescript");
    const drawn = coloursFrom(one, next);
    expect(drawn).not.toBe(next);
    show(drawn)();
    const again = codeFile("c.ts", text, "typescript");
    expect(again).not.toBe(drawn);
    expect(pool.getFileResultCache(again)).toBeUndefined();
    // Its own colours came before it was left, so it keeps them.
    const leaveDrawn = show(drawn);
    await highlight(again);
    recolour(drawn, again);
    expect(colours(drawn)).toBe(colours(again));
    leaveDrawn();
    expect(codeFile("c.ts", text, "typescript")).toBe(drawn);
    // The first text once more: it is drawn as it was, and not from the rows of the second.
    leaveOne();
    const back = codeFile("c.ts", "let a = 1;\nlet b = 2;", "typescript");
    expect(back).toBe(one);
    const own = colours(one);
    expect(coloursFrom(drawn, back)).toBe(one);
    expect(colours(one)).toBe(own);
  });
});
