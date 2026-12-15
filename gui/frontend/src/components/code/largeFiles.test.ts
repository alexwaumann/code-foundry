import { describe, expect, it } from "vitest";
import { holdLargeFile, isLargeFile, keepRows, LARGE_FILE, largeFile, largeFileHighlighted, largeFilePool } from "./largeFiles";

const lines = (characters: number, each: number) => Array.from({ length: Math.ceil(characters / each) }, () => "x".repeat(each)).join("\n");

describe("isLargeFile", () => {
  it.each([
    ["no text", "", false],
    ["a few lines", lines(1000, 50), false],
    ["as much as is highlighted at once", lines(LARGE_FILE, 50), false],
    ["more than that", lines(LARGE_FILE + 1, 50), true],
    ["more than that on few lines", lines(LARGE_FILE + 1, 1000), true],
    ["one line the library leaves plain", "x".repeat(1_000_000), false],
    ["such lines around a short file", ["x".repeat(500_000), lines(1000, 50), "x".repeat(500_000)].join("\n"), false],
  ])("%s", (_name, text, large) => {
    expect(isLargeFile(text)).toBe(large);
  });
});

describe("largeFile", () => {
  it("is one file for the same text under the same name and language", () => {
    const file = largeFile({ name: "a.ts", contents: "let a;" });
    expect(largeFile({ name: "a.ts", contents: ["let", "a;"].join(" ") })).toBe(file);
    expect(largeFile({ name: "a.ts", contents: "let b;" })).not.toBe(file);
    expect(largeFile({ name: "b.ts", contents: "let a;" })).not.toBe(file);
    expect(largeFile({ name: "a.ts", contents: "let a;", lang: "xml" })).not.toBe(file);
  });

  it("stays the same while a view shows it, however many came after", () => {
    const open = () => largeFile({ name: "open.ts", contents: "let a;" });
    const others = () => { for (let i = 0; i < 10; i++) largeFile({ name: `${String(i)}.ts`, contents: "" }); };
    const file = open();
    const release = [holdLargeFile(file), holdLargeFile(file)];
    others();
    expect(open()).toBe(file);
    release[0]?.();
    others();
    expect(open()).toBe(file);
    release[1]?.();
    others();
    expect(open()).not.toBe(file);
  });
});

describe("the pool", () => {
  it("keeps rows of its own when an editor takes a view's", async () => {
    const file = largeFile({ name: "rows.ts", contents: "let a = 1;\nlet b = 2;" });
    const release = holdLargeFile(file);
    await largeFileHighlighted(file);
    const taken = largeFilePool().getFileResultCache(file)?.result.code ?? [];
    keepRows(file);
    for (const row of taken) if (row.type === "element") row.properties["data-line"] = 99;
    const kept = largeFilePool().getFileResultCache(file)?.result.code ?? [];
    expect(kept.map((row) => row.type === "element" && row.properties["data-line"])).toEqual([1, 2]);
    release();
  });
});
