import { parseDiffFromFile, type FileContents } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { changesOf, compareSides } from "./compareSides";

function run<T>(steps: Generator<undefined, T>): T {
  for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
}

/** A small generator of random numbers, the same each run. */
function random(seed: number) {
  let s = seed;
  return (below: number) => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return Math.floor((s / 2 ** 32) * below);
  };
}

/** The library's own diff, whose key ours is not compared with. */
const theirs = (old: FileContents | null, neu: FileContents) => ({ ...parseDiffFromFile(old, neu), cacheKey: "k" });
const file = (contents: string, name = "a.ts"): FileContents => ({ name, contents });

describe("compareSides", () => {
  it.each<[string, FileContents | null, FileContents]>([
    ["the same text", file("a\nb\n"), file("a\nb\n")],
    ["no text at all", file(""), file("")],
    ["a new file", null, file("a\nb\n")],
    ["a new file with nothing in it", null, file("")],
    ["a file emptied", file("a\nb\n"), file("")],
    ["a file filled", file(""), file("a\nb")],
    ["no line break at the end, before", file("a\nb"), file("a\nb\n")],
    ["no line break at the end, after", file("a\nb\n"), file("a\nb")],
    ["no line break at the end, both", file("a\nb\nc"), file("x\nb\nc")],
    ["Windows line breaks in one", file("a\r\nb\r\nc\r\n"), file("a\nb\r\nc\n")],
    ["a renamed file", file("a\nb\n", "dir/a b.ts"), file("a\nc\n", 'dir/"q".ts')],
    ["a renamed file, the same text", file("a\n", "a.ts"), file("a\n", "b.ts")],
    ["a name in quotes", file("a\n", 'é "q".ts'), file("b\n", 'é "q".ts')],
    ["a language", file("a\n"), { ...file("b\n"), lang: "xml" }],
    ["lines like a patch's own", file("@@ -1,1 +1,1 @@\n-- x\n\\ No newline at end of file\n"), file("--- a\n+++ b\n@@ x\n\n")],
  ])("gives the library's diff: %s", (_name, old, neu) => {
    expect(run(compareSides(old, neu, "k"))).toEqual(theirs(old, neu));
  });

  it("gives the library's diff of any two texts", () => {
    const pick = random(7);
    for (let i = 0; i < 400; i++) {
      // Few different lines, so that many paths are as long as each other.
      const kinds = 1 + pick(12);
      const line = () => `line ${String(pick(kinds))}`;
      const old = Array.from({ length: pick(60) }, line);
      const neu = i % 2 ? Array.from({ length: pick(60) }, line) : old.flatMap((l) => (pick(8) === 0 ? [] : pick(8) === 0 ? [line(), l] : [l]));
      const texts = [old, neu].map((l) => l.join("\n") + (pick(3) ? "\n" : "")) as [string, string];
      expect(run(compareSides(file(texts[0]), file(texts[1]), "k"))).toEqual(theirs(file(texts[0]), file(texts[1])));
    }
  });

  it("gives the thread back between slices", () => {
    let now = 0;
    const text = (n: number) => Array.from({ length: 3000 }, (_, i) => `${String(i * n)}\n`).join("");
    const steps = compareSides(file(text(1)), file(text(3)), "k", () => (now += 3));
    let slices = 1;
    while (!steps.next().done) slices++;
    expect(slices).toBeGreaterThan(20);
  });
});

describe("changesOf", () => {
  it("gives a true diff also when it stops looking for the shortest", () => {
    const pick = random(3);
    for (let i = 0; i < 200; i++) {
      const list = () => Int32Array.from({ length: pick(80) }, () => pick(5));
      const [old, neu] = [list(), list()];
      const out: number[] = [];
      let at = 0;
      for (const [a, b, c, d] of run(changesOf(old, neu, () => false, 40))) {
        out.push(...old.subarray(at, a), ...neu.subarray(c, d));
        at = b;
      }
      out.push(...old.subarray(at));
      expect(out).toEqual([...neu]);
    }
  });
});
