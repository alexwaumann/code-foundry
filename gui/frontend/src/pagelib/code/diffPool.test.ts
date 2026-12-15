import { getSharedHighlighter, hydratePartialDiff, parseDiffFromFile, parsePatchFiles, type FileDiffMetadata } from "@pierre/diffs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { DiffPool, LARGE_DIFF } from "./diffPool";

type Viewer = Parameters<DiffPool["highlightDiffAST"]>[0];

/** More than is highlighted in one go, with a blank line in it. */
const many = Array.from({ length: 1500 }, (_, i) => (i === 1 ? "" : `const value${String(i)} = "text";`));
const text = (lines: string[]) => `${lines.join("\n")}\n`;
let made = 0;
const compare = (old: string[], now: string[]): FileDiffMetadata => ({ ...parseDiffFromFile({ name: "a.ts", contents: text(old) }, { name: "a.ts", contents: text(now) }), cacheKey: `d${String(++made)}` });
const change = (lines: string[], at: number, line: string) => lines.map((was, i) => (i === at ? line : was));

let pool: DiffPool;
beforeEach(async () => {
  await getSharedHighlighter({ themes: [], langs: ["typescript"] });
  pool = new DiffPool();
  await pool.initialize();
});

/** Resolves once the diff a view waits for is highlighted. */
const highlighted = (diff: FileDiffMetadata) =>
  new Promise<void>((done, fail) => {
    pool.highlightDiffAST({ onHighlightSuccess: () => { done(); }, onHighlightError: fail } as unknown as Viewer, diff);
  });
// The language was used before: a small diff waits for no expression to be compiled.
beforeAll(async () => {
  await getSharedHighlighter({ themes: [], langs: ["typescript"] });
  pool = new DiffPool();
  await pool.initialize();
  await highlighted(compare(many, [...many, "let a = 1;", "let b;"]));
});
interface Node { value?: string; children?: Node[]; properties?: { style?: unknown } }
const textOf = (node: Node): string => node.value ?? (node.children ?? []).map(textOf).join("");
/** The lines that have no colour, from 0, of rows that are drawn. */
const plain = (rows: unknown[] | undefined) => (rows as Node[]).flatMap((row, at) => (JSON.stringify(row).includes("color:") || !textOf(row).trim() ? [] : [at]));

describe("DiffPool", () => {
  it("has a small diff's colours when it is first drawn, and the same rows after", () => {
    const diff = compare(["let a = 1;"], ["let a = 2;"]);
    const rows = pool.getDiffResultCache(diff)?.result;
    expect([plain(rows?.code.deletionLines), plain(rows?.code.additionLines)]).toEqual([[], []]);
    expect(pool.getDiffResultCache(diff)?.result).toBe(rows);
  });

  it("highlights no more at once in a turn than one large diff would take", async () => {
    const half = many.slice(0, 900);
    const diffs = [compare(half.slice(450), change(half.slice(450), 0, "let a;")), compare(half.slice(0, 450), change(half.slice(0, 450), 3, "let b;"))];
    expect(diffs.map((diff) => 2 * text(diff.additionLines).length > LARGE_DIFF / 2)).toEqual([true, true]);
    expect(diffs.map((diff) => pool.getDiffResultCache(diff) !== undefined)).toEqual([true, false]);
    await new Promise((next) => setTimeout(next, 0));
    expect(diffs.map((diff) => pool.getDiffResultCache(diff) !== undefined)).toEqual([true, true]);
  });

  it("has the text of a large one at first, its blank lines as they will be, and then its colours", async () => {
    const diff = compare(many, change(many, 4, "let changed = 1;"));
    expect(pool.getDiffResultCache(diff)).toBeUndefined();
    const first = pool.getPlainDiffAST(diff, 0, 8);
    expect(plain(first?.code.additionLines.slice(0, 8))).toEqual([0, 2, 3, 4, 5, 6, 7]);
    await highlighted(diff);
    const then = pool.getDiffResultCache(diff)?.result.code;
    expect(plain(then?.additionLines)).toEqual([]);
    const texts = (rows: unknown[] | undefined) => (rows as Node[]).slice(0, 5).map(textOf);
    expect(texts(then?.additionLines)).toEqual(texts(first?.code.additionLines));
  });

  it("gives up a large diff that no view waits for any more", async () => {
    const viewer = { onHighlightSuccess: () => undefined, onHighlightError: () => undefined } as unknown as Viewer;
    const [left, stays] = [compare(many, change(many, 4, "let left;")), compare(many, change(many, 4, "let stays;"))];
    pool.highlightDiffAST(viewer, left);
    pool.cleanUpTasks(viewer);
    await highlighted(stays);
    expect([pool.getDiffResultCache(left), plain(pool.getDiffResultCache(stays)?.result.code.additionLines)]).toEqual([undefined, []]);
  });

  it("keeps the colours of the lines that stayed when a large diff changes", async () => {
    const before = compare(many, change(many, 4, "let changed = 1;"));
    await highlighted(before);
    const middle = compare(many, ["let top;", ...change(many, 6, "let other = 2;")]);
    pool.carryColours(before, middle);
    // Line 5 is the old one again, which this side had not.
    expect(plain(pool.getPlainDiffAST(middle, 0, 20)?.code.additionLines.slice(0, 20))).toEqual([0, 5, 7]);
    // Changed again before it had any of its own.
    const last = compare(many, ["let top;", "let next;", ...change(many, 6, "let other = 2;")]);
    pool.carryColours(middle, last);
    const rows = pool.getPlainDiffAST(last, 0, 20)?.code;
    expect([plain(rows?.additionLines.slice(0, 20)), plain(rows?.deletionLines.slice(0, 18))]).toEqual([[0, 1, 6, 8], []]);
  });

  it("keeps the colours of a patch's hunks when the whole files come", () => {
    const now = change(many, 700, "let changed = 1;");
    const hunk = [...many.slice(697, 700).map((l) => ` ${l}`), `-${many[700] ?? ""}`, "+let changed = 1;", ...many.slice(701, 704).map((l) => ` ${l}`)];
    const [patch] = parsePatchFiles(`--- a/a.ts\n+++ b/a.ts\n@@ -698,7 +698,7 @@\n${hunk.join("\n")}\n`)[0]?.files ?? [];
    if (!patch) throw new Error("no patch");
    const part = { ...patch, cacheKey: "p" };
    expect(plain(pool.getDiffResultCache(part)?.result.code.additionLines)).toEqual([]);
    const whole = { ...hydratePartialDiff("clone", part, { oldFile: { name: "a.ts", contents: text(many) }, newFile: { name: "a.ts", contents: text(now) } }), cacheKey: "p:hydrated" };
    void pool.primeDiffHighlightCache(whole);
    const rows = pool.getPlainDiffAST(whole, 0, 10)?.code;
    for (const side of [rows?.additionLines, rows?.deletionLines]) expect(plain(side?.slice(697, 704))).toEqual([]);
  });
});
