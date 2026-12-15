/**
 * Highlights a diff in slices, beside what highlightSlices.ts does for a file. @pierre/diffs
 * colours both sides whole and in one go, 14 s for a file of 30,000 lines in the app's web
 * view, and marks the words that changed at the same time. Here the library still draws the
 * rows, plain and with those marks, a window at a time; the colours are read from each side
 * in slices and put into them. So the coloured rows are the plain ones, the same text in the
 * same boxes, and the rows the library would have made itself.
 *
 * A line both sides have is read once: where the old side comes to unchanged lines in the
 * same state as the new side did, their colours are the same.
 */
import { cleanLastNewline, getFiletypeFromFileName, getLineNodes, renderDiffWithHighlighter, type DiffsHighlighter, type FileDiffMetadata } from "@pierre/diffs";
import { prepared } from "./highlightSlices";
import { SLICE_MS } from "./turns";

export type RenderedDiff = ReturnType<typeof renderDiffWithHighlighter>;
export type DiffRenderOptions = Parameters<typeof renderDiffWithHighlighter>[2];
type Language = NonNullable<FileDiffMetadata["lang"]>;
/** None is the start of a text. */
type GrammarState = ReturnType<DiffsHighlighter["getLastGrammarState"]> | undefined;
export type Node = RenderedDiff["code"]["additionLines"][number];
type Row = Extract<Node, { type: "element" }>;
/** A line's coloured pieces. */
export type Pieces = Row["children"];

/** Unchanged lines: `lines` from `old` on in the old side are those from `neu` on in the new. */
interface Run {
  old: number;
  neu: number;
  lines: number;
}
/** Lines the library highlights as one text: both sides whole, or each hunk of a patch that has no more. */
interface Part {
  old: [from: number, to: number];
  neu: [from: number, to: number];
  runs: Run[];
}

function partsOf(diff: FileDiffMetadata): Part[] {
  const parts: Part[] = [];
  const whole: Part = { old: [0, diff.deletionLines.length], neu: [0, diff.additionLines.length], runs: [] };
  if (!diff.isPartial) parts.push(whole);
  let oldAt = 0;
  let newAt = 0;
  const runTo = (part: Part, old: number, neu: number) => {
    const lines = old - oldAt;
    if (lines > 0 && neu - newAt === lines) part.runs.push({ old: oldAt, neu: newAt, lines });
  };
  for (const hunk of diff.hunks) {
    const part: Part = diff.isPartial ? { old: [hunk.deletionLineIndex, hunk.deletionLineIndex + hunk.deletionCount], neu: [hunk.additionLineIndex, hunk.additionLineIndex + hunk.additionCount], runs: [] } : whole;
    if (diff.isPartial) {
      parts.push(part);
      [oldAt] = part.old;
      [newAt] = part.neu;
    }
    for (const content of hunk.hunkContent) {
      if (content.type === "context") continue;
      // A hunk with nothing on one side names the line before it.
      const old = content.deletionLineIndex + (hunk.deletionCount === 0 && !diff.isPartial ? 1 : 0);
      const neu = content.additionLineIndex + (hunk.additionCount === 0 && !diff.isPartial ? 1 : 0);
      runTo(part, old, neu);
      oldAt = old + content.deletions;
      newAt = neu + content.additions;
    }
    if (diff.isPartial) runTo(part, part.old[1], part.neu[1]);
  }
  if (!diff.isPartial) runTo(whole, whole.old[1], whole.neu[1]);
  return parts;
}

/** Whether what follows is highlighted the same from either state. */
function sameState(a: GrammarState, b: GrammarState): boolean {
  if (a === b) return true;
  const stack = (s: GrammarState) => s?.getInternalStack() as { equals: (other: unknown) => boolean } | undefined;
  return stack(a)?.equals(stack(b)) ?? false;
}

const textLength = (node: Node): number => (node.type === "text" ? node.value.length : node.type === "element" ? node.children.reduce((n, c) => n + textLength(c), 0) : 0);

/** Puts a line's coloured pieces into its plain row, inside the marks of the words that changed. Without any the row stays plain. */
export function paint(row: Node, pieces: Pieces | undefined): void {
  if (row.type !== "element" || !pieces) return;
  // The library gives an empty line this.
  if (pieces.length === 0) {
    row.children = [{ type: "text", value: "\n" }];
    return;
  }
  let piece = 0;
  let at = 0;
  const take = (length: number): Pieces => {
    const taken: Pieces = [];
    let left = length;
    for (let whole = pieces[piece]; whole && left > 0; whole = pieces[piece]) {
      const size = textLength(whole);
      const n = Math.min(left, size - at);
      if (n === size) taken.push(whole);
      else if (whole.type === "element") {
        const text = whole.children.map((c) => (c.type === "text" ? c.value : "")).join("");
        taken.push({ ...whole, children: [{ type: "text", value: text.slice(at, at + n) }] });
      }
      left -= n;
      at += n;
      if (at < size) continue;
      piece++;
      at = 0;
    }
    return taken;
  };
  row.children = row.children.flatMap((child) => (child.type === "element" && "data-diff-span" in child.properties ? [{ ...child, children: take(textLength(child)) }] : take(textLength(child))));
}

/** What `paint` put into a row; undefined for an empty line's. */
export function piecesOf(row: Node | undefined): Pieces | undefined {
  if (row?.type !== "element" || textLength(row) === 0) return undefined;
  const pieces = row.children.flatMap((child) => (child.type === "element" && "data-diff-span" in child.properties ? child.children : [child]));
  return pieces.some((piece) => piece.type === "text") ? undefined : pieces;
}

/** Highlights `diff` in slices; each `next()` does one and the last returns what the library's own highlighting would. */
export function* highlightDiff(diff: FileDiffMetadata, highlighter: DiffsHighlighter, options: DiffRenderOptions, now: () => number = () => performance.now()): Generator<undefined, RenderedDiff> {
  const { theme, ...rest } = options;
  const newLanguage: Language = diff.lang ?? getFiletypeFromFileName(diff.name);
  const oldLanguage: Language = diff.lang ?? getFiletypeFromFileName(diff.prevName ?? diff.name);
  let start = now();
  // As many lines at a time as half a slice allows; a language's first costs the most.
  let lines = 1;

  /** Reads the colours of lines [from, to) of one side; the state they leave. */
  function* read(source: readonly string[], from: number, to: number, lang: Language, state: GrammarState, pieces: Pieces[]): Generator<undefined, GrammarState> {
    if (now() - start >= SLICE_MS) {
      yield;
      start = now();
    }
    const began = now();
    const code = cleanLastNewline(source.slice(from, to).join(""));
    const config = { ...rest, lang, theme: theme as string, defaultColor: false as const, tokenizeTimeLimit: 0, ...(state && { grammarState: state }) };
    // Shiki brings a copy of hast's types of its own.
    const root = (yield* prepared(highlighter.getLanguage(lang), () => highlighter.codeToHast(code, config), now)) as Parameters<typeof getLineNodes>[0];
    let at = from;
    for (const line of getLineNodes(root)) if (line.type === "element") pieces[at++] = line.children;
    if (to - from >= lines) lines = Math.max(1, Math.min(lines * 2, Math.round((lines * SLICE_MS) / 2 / Math.max(now() - began, 0.25))));
    return highlighter.getLastGrammarState(root);
  }

  const oldPieces: Pieces[] = [];
  const newPieces: Pieces[] = [];
  for (const { old, neu, runs } of partsOf(diff)) {
    // The state before each line of the new side that reading began or stopped at. It stops
    // where unchanged lines begin and end.
    const states = new Map<number, GrammarState>();
    let state: GrammarState = undefined;
    const stops = runs.flatMap((r) => [r.neu, r.neu + r.lines]);
    let stop = 0;
    for (let at = newLanguage === "text" ? neu[1] : neu[0]; at < neu[1]; ) {
      while ((stops[stop] ?? Infinity) <= at) stop++;
      const to = Math.min(at + lines, stops[stop] ?? Infinity, neu[1]);
      states.set(at, state);
      state = yield* read(diff.additionLines, at, to, newLanguage, state, newPieces);
      at = to;
    }
    states.set(neu[1], state);
    state = undefined;
    let next = 0;
    for (let at = oldLanguage === "text" ? old[1] : old[0]; at < old[1]; ) {
      let run = runs[next];
      while (run && run.old + run.lines <= at) run = runs[++next];
      let to = Math.min(at + lines, old[1]);
      if (run && run.old > at) to = Math.min(to, run.old);
      else if (run && oldLanguage === newLanguage) {
        const ahead = run.neu - run.old;
        const end = run.old + run.lines;
        if (states.has(at + ahead) && sameState(states.get(at + ahead), state)) {
          for (; at < end; at++) oldPieces[at] = newPieces[at + ahead] ?? [];
          state = states.get(end + ahead);
          continue;
        }
        // The two may come to the same state further on.
        to = Math.min(to, end);
        for (let line = at + 1; line < to; line++) if (states.has(line + ahead)) to = line;
      }
      state = yield* read(diff.deletionLines, at, to, oldLanguage, state, oldPieces);
      at = to;
    }
  }

  let done: RenderedDiff | undefined;
  let rows = 100;
  for (let from = 0; ; ) {
    yield;
    start = now();
    const part = renderDiffWithHighlighter(diff, highlighter, options, { forcePlainText: true, startingLine: from, totalLines: rows, expandedHunks: true });
    done ??= { ...part, code: { additionLines: [], deletionLines: [] } };
    const { additionLines, deletionLines } = done.code;
    const put = (side: Node[], pieces: Pieces[]) => (row: Node, line: number) => {
      // A window holds rows of the unified diff and of the split one, so a row can come twice.
      if (side[line]) return;
      paint(row, pieces[line]);
      side[line] = row;
    };
    part.code.additionLines.forEach(put(additionLines, newPieces));
    part.code.deletionLines.forEach(put(deletionLines, oldPieces));
    from += rows;
    if (from >= diff.unifiedLineCount) return done;
    rows = Math.max(20, Math.min(rows * 2, Math.round((rows * SLICE_MS) / Math.max(now() - start, 0.5))));
  }
}
