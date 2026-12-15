/**
 * The colours of a fenced block in a page's Markdown: the app's highlighter for Markdown
 * (lib/highlight), which is another than the one a file has (Code), run in slices of the
 * page's thread.
 */
import { grammarFor, highlightTree, treeLines, type HastNode, type Token } from "@/lib/highlight";
import type { Coloured } from "../MarkdownFence";
import { inTurns, SLICE_MS } from "./turns";

/** Characters in a block's first slice: a grammar's first run costs the most. */
const FIRST = 2000;
/** The most in one slice, however fast it goes, unless a comment or a string is longer. */
const MOST = 64_000;

/**
 * How many whole lines of `code` can be taken from `tree` so that the rest, highlighted by
 * itself, gets the colours it would have had: up to the last line break outside every scope
 * with a top-level line after it. `loose`: whatever the next line looks like.
 */
export function linesAtRest(tree: HastNode, code: string, loose = false): number {
  let rest = 0;
  let line = 0;
  let at = 0;
  const walk = (node: HastNode, scoped: boolean) => {
    if (node.type !== "text") {
      for (const child of node.children ?? []) walk(child, scoped || node.type === "element");
      return;
    }
    const text = node.value ?? "";
    for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", nl + 1)) {
      line++;
      if (!scoped && (loose || /[^\s)\]}]/.test(code.charAt(at + nl + 1)))) rest = line;
    }
    at += text.length;
  };
  walk(tree, false);
  return rest;
}

/** A block's lines of tokens, the same as highlightLines gives; each `next()` does a slice. */
export function* colourFence(code: string, grammar: string, now: () => number = () => performance.now(), first = FIRST): Generator<undefined, Token[][]> {
  const lines: Token[][] = [];
  let size = first;
  for (let from = 0; ; ) {
    const start = now();
    const nl = from + size < code.length ? code.indexOf("\n", from + size) : -1;
    const last = nl < 0;
    const part = last ? code.slice(from) : code.slice(from, nl + 1);
    const tree = highlightTree(part, grammar);
    const drawn = treeLines(tree);
    if (last) {
      for (const line of drawn) lines.push(line);
      return lines;
    }
    // A list that is one long array has no line at the top level to go on from.
    const rest = linesAtRest(tree, part) || (size >= MOST / 2 ? linesAtRest(tree, part, true) : 0);
    for (const line of drawn.slice(0, rest)) lines.push(line);
    for (let n = 0; n < rest; n++) from = code.indexOf("\n", from) + 1;
    const took = Math.max(now() - start, 0.5);
    size = rest === 0 ? size * 2 : Math.max(first, Math.min(size * 2, MOST, Math.round((part.length * SLICE_MS) / took)));
    yield;
  }
}

/**
 * Colours a block: `put` gets the next `piece` lines of it at a time, as a change to what is
 * there, so that the page has its thread between them. Does nothing for a language without
 * colours, and stops once `wanted` says nobody shows the block.
 */
export async function colourIn(code: string, lang: string, piece: number, wanted: () => boolean, put: (change: (now: Coloured | null) => Coloured) => void): Promise<void> {
  const grammar = grammarFor(lang);
  if (!grammar) return;
  const tokens = await inTurns(colourFence(code, grammar), wanted);
  if (!tokens) return;
  const text = code.split("\n");
  await inTurns(
    (function* () {
      for (let to = piece; ; to += piece) {
        put((now) => ({
          text: [...text.slice(0, to), ...(now?.text.slice(to) ?? [])],
          tokens: [...tokens.slice(0, to), ...(now?.tokens.slice(to) ?? [])],
        }));
        if (to >= text.length) return true;
        yield;
      }
    })(),
    wanted,
  );
}
