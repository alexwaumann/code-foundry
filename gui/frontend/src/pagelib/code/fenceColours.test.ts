// @vitest-environment node
import { describe, expect, it } from "vitest";
import { grammarFor, highlightLines, highlightTree } from "@/lib/highlight";
import type { Coloured } from "../MarkdownFence";
import { colourFence, colourIn, linesAtRest } from "./fenceColours";
import threadCss from "@/components/thread/thread.css?raw";
import thisFile from "./fenceColours.ts?raw";
import surface from "@/components/plugin/PluginSurface.tsx?raw";

/** The last thing a generator returns, with how many slices it took. */
function drain<T>(steps: Generator<undefined, T>): { value: T; slices: number } {
  for (let slices = 1; ; slices++) {
    const step = steps.next();
    if (step.done) return { value: step.value, slices };
  }
}

describe("a fenced block's colours in slices", () => {
  const python = `"""\n${"doc\n\n".repeat(300)}"""\nimport os\n\nif os.name:\n    print("x")  # y\n`;
  it.each([
    ["css", threadCss],
    ["ts", thisFile],
    ["tsx", surface],
    ["json", JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ i, name: `n${String(i)}`, on: true })), null, 2)],
    ["python", python],
    ["bash", "cat <<EOF\n\necho $HOME\n\nEOF\nls -la | grep x\n".repeat(60)],
  ])("are those of the whole block: %s", (lang, code) => {
    // A clock that says each slice took its time, so none grows.
    let now = 0;
    const { value, slices } = drain(colourFence(code, grammarFor(lang), () => (now += 8), 500));
    expect(slices).toBeGreaterThan(1);
    expect(value).toEqual(highlightLines(code, grammarFor(lang)));
  });

  it("go on only from a line at the top level, outside a string or a comment", () => {
    const rest = (code: string) => linesAtRest(highlightTree(code, "typescript"), code);
    expect(rest("a();\nb();\nc")).toBe(2);
    expect(rest("a();\nf(() => {\n  b();\n});\nc")).toBe(4);
    expect(rest("a();\nconst x = `\nb\nc")).toBe(1);
  });

  it("come a piece at a time, over what was there, and not at all without a language or a reader", async () => {
    const put: Coloured[] = [];
    const colour = async (lang: string, wanted = () => true) => {
      put.length = 0;
      await colourIn("let a\nlet b\nlet c", lang, 2, wanted, (change) => put.push(change(put.at(-1) ?? { text: ["x", "y", "z"], tokens: [[], [], []] })));
      return put.map(({ text, tokens }) => [text, tokens.map((line) => line.length)]);
    };
    expect(await colour("ts")).toEqual([[["let a", "let b", "z"], [2, 2, 0]], [["let a", "let b", "let c"], [2, 2, 2]]]);
    expect(await colour("mermaid")).toEqual([]);
    expect(await colour("ts", () => false)).toEqual([]);
    expect(await colour("ts", () => put.length < 1)).toHaveLength(1);
  });
});
