import { getSharedHighlighter, registerCustomTheme, renderFileWithHighlighter } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { shikiTheme } from "@/lib/codeScopes";
import { highlightFile, quickly, SliceWorker, wanted } from "./highlightSlices";

const theme = shikiTheme("slices", "dark", (slot) => `var(${slot})`);
registerCustomTheme("slices", () => Promise.resolve(theme));
const options = { theme: "slices", useTokenTransformer: false, tokenizeMaxLineLength: 1000 } as Parameters<typeof highlightFile>[2];

/** A clock on which every look takes `ms`. */
function clock(ms: number) {
  let now = 0;
  return () => (now += ms);
}

const block = ["/* a comment", "   over two lines */", "const a = `one ${1 +", "  2} two`;", "", "function f() { return /x/g; }"];
const long = Array.from({ length: 60 }, () => block).flat();

describe("highlightFile", () => {
  it.each([
    ["no text", ""],
    ["one line", "let a = 1"],
    ["a last line break", "let a = 1;\nlet b;\n"],
    ["only line breaks", "\n\n\n"],
    ["strings and comments over many lines", long.join("\n")],
    ["Windows line breaks", long.join("\r\n") + "\r\n"],
  ])("gives the rows of the whole file: %s", async (_name, contents) => {
    const highlighter = await getSharedHighlighter({ themes: ["slices"], langs: ["typescript"] });
    const file = { name: "a.ts", contents };
    // So slow that a slice is one line, and goes on in the middle of a comment or a string.
    const steps = highlightFile(file, highlighter, options, clock(8));
    let slices = 1;
    let step = steps.next();
    for (; !step.done; step = steps.next()) slices++;
    expect(slices).toBeGreaterThanOrEqual(contents.trimEnd().split("\n").length);
    expect(step.value.code).toEqual(renderFileWithHighlighter(file, highlighter, options).code);
  });

  it("gives the thread back while it prepares a language", async () => {
    const highlighter = await getSharedHighlighter({ themes: ["slices"], langs: ["python"] });
    const steps = highlightFile({ name: "a.py", contents: "a = 1" }, highlighter, options, clock(3));
    let slices = 1;
    while (!steps.next().done) slices++;
    expect(slices).toBeGreaterThan(5);
  });
});

describe("quickly", () => {
  it("leaves a language that is new to slices, and highlights at once what they have prepared", async () => {
    const highlighter = await getSharedHighlighter({ themes: ["slices"], langs: ["ruby"] });
    const file = { name: "a.rb", contents: "def a\n  1\nend" };
    const at = () => quickly([highlighter.getLanguage("ruby")], () => renderFileWithHighlighter(file, highlighter, options).code, 0);
    expect(at()).toBeUndefined();
    const steps = highlightFile(file, highlighter, options);
    let step = steps.next();
    while (!step.done) step = steps.next();
    expect(at()).toEqual(step.value.code);
  });

  it("compiles the few that are missing itself", async () => {
    const highlighter = await getSharedHighlighter({ themes: ["slices"], langs: ["lua"] });
    const file = { name: "a.lua", contents: "local a = 1" };
    expect(quickly([highlighter.getLanguage("lua")], () => renderFileWithHighlighter(file, highlighter, options).code, Infinity)).toHaveLength(1);
  });

  it("lets other errors through", () => {
    expect(() => { quickly([], () => { throw new Error("no such theme"); }, 0); }).toThrow("no such theme");
  });
});

describe("the library's own highlighting", () => {
  it("still meets what no slice has prepared, between slices and after them", async () => {
    const highlighter = await getSharedHighlighter({ themes: ["slices"], langs: ["rust"] });
    const small = (contents: string) => () => renderFileWithHighlighter({ name: "b.rs", contents }, highlighter, options);
    const steps = highlightFile({ name: "a.rs", contents: "let a = 1;\nlet b = 2;" }, highlighter, options, clock(8));
    steps.next();
    expect(small("/* a */ fn f() {}")).not.toThrow();
    while (!steps.next().done);
    expect(small('#[test]\nimpl<\'a> T<\'a> { fn g(&self) -> &str { r#"x"# } }')).not.toThrow();
  });
});

describe("SliceWorker", () => {
  it("stops a file nobody shows any more", async () => {
    const worker = new SliceWorker(() => undefined);
    const answers: { id: string; result?: { code: unknown[] } }[] = [];
    worker.addEventListener("message", (e) => answers.push((e as MessageEvent<(typeof answers)[number]>).data));
    const resolvedLanguages = [{ name: "typescript" }] as never;
    worker.postMessage({ type: "initialize", id: "1", renderOptions: options } as never);
    const kept = { name: "a.ts", contents: "let a" };
    const dropped = { name: "b.ts", contents: "let b" };
    wanted.add(kept);
    worker.postMessage({ type: "file", id: "2", file: kept, resolvedLanguages } as never);
    worker.postMessage({ type: "file", id: "3", file: dropped, resolvedLanguages } as never);
    await expect.poll(() => answers.length).toBe(3);
    const rows = (id: string) => answers.find((a) => a.id === id)?.result?.code.length;
    expect([rows("2"), rows("3")]).toEqual([1, 0]);
    wanted.delete(kept);
  });
});
