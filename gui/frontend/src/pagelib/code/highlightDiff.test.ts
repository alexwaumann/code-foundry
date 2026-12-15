import { getSharedHighlighter, parseDiffFromFile, parsePatchFiles, registerCustomTheme, renderDiffWithHighlighter, type FileDiffMetadata } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { shikiTheme } from "@/lib/codeScopes";
import { highlightDiff, type DiffRenderOptions } from "./highlightDiff";

registerCustomTheme("diff-slices", () => Promise.resolve(shikiTheme("diff-slices", "dark", (slot) => `var(${slot})`)));
const options = { theme: "diff-slices", useTokenTransformer: false, tokenizeMaxLineLength: 1000, lineDiffType: "word-alt", maxLineDiffLength: 1000 } as DiffRenderOptions;
const highlighter = getSharedHighlighter({ themes: ["diff-slices"], langs: ["typescript", "python", "text"] });

const block = ["/* a comment", "   over two lines */", "const a = `one ${1 +", "  2} two`;", "", "function f(x: number) { return /x/g; }", "\t// tabbed  words ", "let long = [1, 2, 3];"];
const base = Array.from({ length: 12 }, (_, i) => block.map((l) => l.replace("a =", `a${String(i)} =`))).flat();
const edit = (at: number, remove: number, ...lines: string[]) => [...base.slice(0, at), ...lines, ...base.slice(at + remove)];
const text = (lines: string[], nl = "\n") => lines.join(nl) + nl;
const sides = (old: string, neu: string, [from, to] = ["a.ts", "a.ts"]) => parseDiffFromFile({ name: from, contents: old }, { name: to, contents: neu });

/** A patch whose hunks each put `add` in place of `remove` lines at a line of `base`. */
function patch(around: number, ...hunks: [at: number, remove: number, ...add: string[]][]) {
  let ahead = 0;
  const body = hunks.map(([at, remove, ...add]) => {
    const [from, to] = [at - around, at + remove + around];
    const range = (start: number, count: number) => `${String(count ? start + 1 : start)},${String(count)}`;
    const head = `@@ -${range(from, to - from)} +${range(from + ahead, to - from - remove + add.length)} @@`;
    ahead += add.length - remove;
    return [head, ...base.slice(from, at).map((l) => ` ${l}`), ...base.slice(at, at + remove).map((l) => `-${l}`), ...add.map((l) => `+${l}`), ...base.slice(at + remove, to).map((l) => ` ${l}`)].join("\n");
  });
  const [read] = parsePatchFiles(`--- a/a.ts\n+++ b/a.ts\n${body.join("\n")}\n`);
  const [diff] = read?.files ?? [];
  if (!diff) throw new Error("no patch");
  return diff;
}

/** Every slice one line, so that it stops in the middle of comments and strings. */
async function sliced(diff: FileDiffMetadata, ms = 8) {
  let now = 0;
  const steps = highlightDiff(diff, await highlighter, options, () => (now += ms));
  let slices = 1;
  for (let step = steps.next(); ; step = steps.next()) {
    if (step.done) return { slices, rows: step.value };
    slices++;
  }
}

const cases: [string, FileDiffMetadata][] = [
  ["a changed word", sides(text(base), text(edit(37, 1, "function g(x: string) { return /y/g; }")))],
  ["lines added and removed", sides(text(base), text(edit(20, 5, "let b;", "", "// c")))],
  ["a comment opened over what follows", sides(text(base), text(edit(45, 0, "/* not closed")))],
  ["a string opened over the end", sides(text(base), text(edit(93, 1, "const s = `open")))],
  ["no line break at the end", sides(base.join("\n"), edit(95, 1, "let last").join("\n"))],
  ["Windows line breaks", sides(text(base, "\r\n"), text(edit(3, 1, "  3} two`;"), "\r\n"))],
  ["more lines than are drawn at a time", sides(text(Array(8).fill(base).flat() as string[]), text([...base, "let more;", ...(Array(7).fill(base).flat() as string[])]))],
  ["a new file", parseDiffFromFile(null, { name: "a.ts", contents: text(base) })],
  ["an emptied file", sides(text(base), "")],
  ["the same text", sides(text(base), text(base))],
  ["another language", sides(text(base), text(edit(9, 1, "x = 1")), ["a.py", "a.ts"])],
  ["no language", sides(text(base), text(edit(9, 1, "x = 1")), ["a.zzz", "a.zzz"])],
  ["a line too long to highlight", sides(text(base), text(edit(9, 1, `"${"x".repeat(1200)}"`)))],
  ["a patch of several hunks", patch(3, [5, 1, "const b = `one ${1 +"], [50, 0, "", "let c;"], [81, 1, "let b = 1;"])],
  ["a patch with only what changed", patch(0, [5, 0, "let n;"], [81, 2], [90, 1, "/* x"])],
];

describe("highlightDiff", () => {
  it.each(cases)("gives the library's rows: %s", async (_name, diff) => {
    const { rows, slices } = await sliced(diff);
    const whole = renderDiffWithHighlighter(diff, await highlighter, options);
    expect(rows.code.additionLines).toEqual(whole.code.additionLines);
    expect(rows.code.deletionLines).toEqual(whole.code.deletionLines);
    expect([rows.themeStyles, rows.baseThemeType]).toEqual([whole.themeStyles, whole.baseThemeType]);
    expect(slices).toBeGreaterThan(1);
  });

  it("reads lines both sides have only once", async () => {
    const one = (diff: FileDiffMetadata) => sliced(diff).then((r) => r.slices);
    const added = await one(parseDiffFromFile(null, { name: "a.ts", contents: text(base) }));
    const changed = await one(sides(text(base), text(edit(20, 1, "let b;"))));
    expect(changed).toBeLessThan(added * 1.3);
  });

  it("changes nothing in a plain row but its colours", async () => {
    const diff = sides(text(base), text(edit(37, 1, "function g(x: string) { return /y/g; }")));
    const plain = renderDiffWithHighlighter(diff, await highlighter, options, { forcePlainText: true, startingLine: 0, totalLines: 1000, expandedHunks: true });
    const bare = (node: unknown): unknown => JSON.parse(JSON.stringify(node, (key, value: unknown) => (key === "style" ? undefined : value)));
    const textOf = (node: { value?: string; children?: never[] }): string => node.value ?? (node.children ?? []).map(textOf).join("");
    const { rows } = await sliced(diff);
    rows.code.additionLines.forEach((row, i) => {
      const was = plain.code.additionLines[i] as { properties: object };
      expect((bare(row) as typeof was).properties).toEqual(was.properties);
      expect(textOf(row as never).replace("\n", "")).toBe(textOf(was as never));
    });
  });
});
