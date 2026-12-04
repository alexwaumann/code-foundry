import { parseDiffFromFile } from "@pierre/diffs";
import { FileArchive, FileCode, FileImage, FileJson, FileTerminal, FileText, File as FileIcon } from "lucide-react";
import { describe, expect, it } from "vitest";
import { fileIconOf, firstChangeLine, formatSize, languageOf, lineCount, linesLabel, pdfMeta, tooLargeHeading, truncatedNotice } from "./fileKind";

describe("languageOf", () => {
  it.each([
    ["a.ts", "TypeScript"],
    ["a.tsx", "TSX"],
    ["a.go", "Go"],
    ["README.md", "Markdown"],
    ["a.json", "JSON"],
    ["x.sh", "Shell"],
    ["a.rs", "Rust"],
    ["a.proto", "Protocol Buffers"],
    ["Makefile", "Makefile"],
    ["a.unknownext", "Plain text"],
  ])("%s → %s", (p, want) => {
    expect(languageOf(p)).toBe(want);
  });
});

describe("fileIconOf", () => {
  it("picks by type", () => {
    expect(fileIconOf("logo.png", "image/png")).toBe(FileImage);
    expect(fileIconOf("spec.pdf", "application/pdf")).toBe(FileText);
    expect(fileIconOf("SPEC.PDF")).toBe(FileText);
    expect(fileIconOf("download", "application/pdf")).toBe(FileText);
    expect(fileIconOf("dist.tar")).toBe(FileArchive);
    expect(fileIconOf("package.json")).toBe(FileJson);
    expect(fileIconOf("run.sh")).toBe(FileTerminal);
    expect(fileIconOf("README.md")).toBe(FileText);
    expect(fileIconOf("main.go")).toBe(FileCode);
    expect(fileIconOf("LICENSE")).toBe(FileIcon);
  });
});

describe("sizes, lines, notices", () => {
  it("formatSize", () => {
    expect([79, 2048, 2_400_000, 4_400_000].map(formatSize)).toEqual(["79 B", "2 KB", "2.3 MB", "4.2 MB"]);
  });

  it.each([
    ["a whole read", 12, { truncated: false }, "12 lines"],
    ["one line", 1, { truncated: false }, "1 line"],
    ["cut at its end", 24644, { truncated: true }, "first 24644 lines"],
    ["cut at its start", 9, { truncated: false, truncatedStart: true }, "last 9 lines"],
    ["one line cut", 1, { truncated: true }, "first 1 line"],
  ] as const)("linesLabel: %s", (_n, n, read, want) => {
    expect(linesLabel(n, read)).toBe(want);
  });

  it("lineCount", () => {
    expect([lineCount(""), lineCount("a"), lineCount("a\n"), lineCount("a\nb"), lineCount("a\nb\n"), lineCount("\n\n")]).toEqual([0, 1, 1, 2, 2, 2]);
  });

  it("truncatedNotice", () => {
    expect(truncatedNotice(4_400_000)).toBe("Showing the first 1 MiB of 4.2 MB");
  });

  it("pdfMeta: pages once counted", () => {
    expect(pdfMeta(4_400_000, null)).toBe("4.2 MB · PDF");
    expect(pdfMeta(4_400_000, 3)).toBe("3 pages · 4.2 MB · PDF");
    expect(pdfMeta(2048, 1)).toBe("1 page · 2 KB · PDF");
  });

  it("tooLargeHeading", () => {
    expect(tooLargeHeading("PDF", 48 * 1024 * 1024)).toBe("PDF · 48.0 MB · too large to show");
    expect(tooLargeHeading("Image", 50_331_648)).toBe("Image · 48.0 MB · too large to show");
  });
});

describe("firstChangeLine", () => {
  const old = Array.from({ length: 30 }, (_, i) => `line ${String(i + 1)}`).join("\n") + "\n";

  it("is the first added line of the new side", () => {
    const neu = old.replace("line 20\n", "line 20 changed\nextra\n");
    expect(firstChangeLine(parseDiffFromFile({ name: "a.ts", contents: old }, { name: "a.ts", contents: neu }))).toBe(20);
  });

  it("an added file starts at 1; no hunks: null", () => {
    expect(firstChangeLine(parseDiffFromFile(null, { name: "a.ts", contents: "x\n" }))).toBe(1);
    expect(firstChangeLine(parseDiffFromFile({ name: "a.ts", contents: old }, { name: "a.ts", contents: old }))).toBeNull();
  });
});
