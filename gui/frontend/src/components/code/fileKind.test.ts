import { describe, expect, it } from "vitest";
import { formatSize, isHtmlFile, lineCount, sourceLanguageOf } from "./fileKind";

describe("sizes, lines, languages", () => {
  it("formatSize", () => {
    expect([79, 2048, 2_400_000, 4_400_000].map(formatSize)).toEqual(["79 B", "2 KB", "2.3 MB", "4.2 MB"]);
  });

  it("lineCount", () => {
    expect([lineCount(""), lineCount("a"), lineCount("a\n"), lineCount("a\nb"), lineCount("a\nb\n"), lineCount("\n\n")]).toEqual([0, 1, 1, 2, 2, 2]);
  });

  it("sourceLanguageOf: only where the name alone gives plain text", () => {
    expect(["a.svg", "a.ndjson", "a.jsonl", "a.ts"].map(sourceLanguageOf)).toEqual(["xml", "jsonl", undefined, undefined]);
  });

  it("isHtmlFile", () => {
    expect(["a.html", "b.HTM", "c.xhtml", "html"].map(isHtmlFile)).toEqual([true, true, false, false]);
  });
});
