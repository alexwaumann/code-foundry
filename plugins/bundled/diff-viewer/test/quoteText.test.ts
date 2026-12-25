import { expect, test } from "bun:test";
import { linesOf, staged } from "../src/quoteText.ts";

const at = { path: "src/queue.ts", side: "head", start: 3, end: 4, text: "" } as const;

test("new lines, with their place and what is compared", () => {
  expect(staged({ ...at, text: " a\n+b\n" }, "Working tree against main")).toEqual({ quote: { file: "src/queue.ts:3-4, in the diff of Working tree against main", text: " a\n+b" } });
  expect(linesOf(at)).toBe("Lines 3–4 of queue.ts");
});

test("old lines say that they are", () => {
  expect(staged({ ...at, side: "base", end: 3, text: "-a" }, "b against a").quote.file).toBe("src/queue.ts:3 (old lines), in the diff of b against a");
  expect(linesOf({ ...at, end: 3 })).toBe("Line 3 of queue.ts");
});

test("lines that begin on one side and end on the other", () => {
  expect(staged({ ...at, side: "base", endSide: "head", end: 9, text: "-a\n+b" }, "b against a").quote.file).toStartWith("src/queue.ts, from old line 3 to new line 9,");
  expect(linesOf({ ...at, side: "base", endSide: "head", text: "-a\n-b\n+c\n" })).toBe("3 lines of queue.ts");
});

test("a long quote is only named", () => {
  expect(staged({ ...at, text: "+x\n".repeat(9000) }, "b against a").quote.text).toBe("");
});
