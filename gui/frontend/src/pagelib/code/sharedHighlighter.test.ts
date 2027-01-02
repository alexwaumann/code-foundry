import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// The library's highlighter as patches/@pierre__diffs@1.5.2.patch makes it: a grammar's
// expressions as ES2018 where they can be, and with the v flag only where they cannot. WebKit
// compiles a v-flag expression many times slower, and a grammar has hundreds.
describe("the shared highlighter", () => {
  /** The flags of each expression made since the library was loaded. */
  const made: string[] = [];
  let colours: (lang: string, code: string) => Promise<Set<string | undefined>>;
  beforeAll(async () => {
    class Noted extends RegExp {
      constructor(pattern: string | RegExp, flags?: string) {
        super(pattern, flags);
        made.push(this.flags);
      }
    }
    vi.stubGlobal("RegExp", Noted);
    const { getSharedHighlighter } = await import("@pierre/diffs");
    colours = async (lang, code) => {
      const highlighter = await getSharedHighlighter({ themes: ["pierre-dark"], langs: [lang] as never[] });
      // No time limit: Shiki leaves the rest of a line without colours after 500 ms, and a language's
      // first line makes its expressions, which takes longer than that on a busy machine.
      return new Set(highlighter.codeToTokensBase(code, { lang, theme: "pierre-dark", tokenizeTimeLimit: 0 }).flat().map((t) => t.color));
    };
  });
  afterAll(() => { vi.unstubAllGlobals(); });

  it("colours TypeScript with no expression of the v flag", async () => {
    made.length = 0;
    expect((await colours("typescript", "export const a: number = 1; // one\n")).size).toBeGreaterThan(2);
    expect(made.length).toBeGreaterThan(50);
    expect(made.filter((flags) => flags.includes("v"))).toEqual([]);
  });

  it("colours a grammar whose expressions need the v flag", async () => {
    // Haskell and Julia have character class intersections, which ES2018 has no way to write.
    made.length = 0;
    expect((await colours("haskell", "main :: IO ()\nmain = putStrLn \"hi\" -- greet\n")).size).toBeGreaterThan(2);
    expect((await colours("julia", "function f(x::Int)\n  return x + 1 # one\nend\n")).size).toBeGreaterThan(2);
    expect(made.some((flags) => flags.includes("v"))).toBe(true);
  });
});
