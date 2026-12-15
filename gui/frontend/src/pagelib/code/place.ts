/**
 * Where a reader is in a file, as values: the line that holds its place when the text changes
 * under it, and the places a page remembers. No DOM.
 */

/** A range of lines, counted from 1, both ends included. */
export interface LineRange {
  start: number;
  end: number;
}

/** The line at the top of the box and how far its row starts below the box's top, in CSS pixels. */
export interface Place {
  line: number;
  offset: number;
  /** How far the lines are scrolled sideways. */
  left: number;
}

/** A place as the page's draft keeps it, with the last `reveal` that was followed there. */
export interface SavedPlace extends Place {
  reveal?: string | number;
}

/** How many lines from `line` on have to be the same for a moved block to be recognised. */
const BLOCK_LINES = 3;

function countLines(text: string, from: number, to: number): number {
  let n = 0;
  for (let at = text.indexOf("\n", from); at >= 0 && at < to; at = text.indexOf("\n", at + 1)) n++;
  return n;
}

/** The offset where `line` starts; the last line's for one past the end. */
function lineStart(text: string, line: number): number {
  let at = 0;
  for (let n = 1; n < line; n++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) break;
    at = nl + 1;
  }
  return at;
}

/** The start of `block` in `text` from `from` on that is nearest to `near` and starts a line; -1 for none. */
function nearest(text: string, block: string, from: number, near: number): number {
  let best = -1;
  for (let at = text.indexOf(block, from); at >= 0; at = text.indexOf(block, at + 1)) {
    if (at > 0 && text[at - 1] !== "\n") continue;
    if (best < 0 || Math.abs(at - near) < Math.abs(best - near)) best = at;
    if (at > near) break;
  }
  return best;
}

/**
 * Where `line` of `before` is in `after`. Lines outside the changed part move with it; one
 * inside is looked for by its text, then kept where it was.
 */
export function movedLine(before: string, after: string, line: number): number {
  // The top of a file stays its top.
  if (line <= 1 || before === after) return line;
  const shorter = Math.min(before.length, after.length);
  let head = 0;
  while (head < shorter && before.charCodeAt(head) === after.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < shorter - head && before.charCodeAt(before.length - 1 - tail) === after.charCodeAt(after.length - 1 - tail)) tail++;
  // The line the first difference is on may be another one that starts the same.
  if (head > 0) head = before.lastIndexOf("\n", head - 1) + 1;
  const start = lineStart(before, line);
  if (start < head) return line;
  const changedEnd = before.length - tail;
  if (start >= changedEnd) return line + countLines(after, head, after.length - tail) - countLines(before, head, changedEnd);
  for (const lines of [BLOCK_LINES, 1]) {
    let end = start;
    for (let n = 0; n < lines; n++) end = before.indexOf("\n", end) + 1 || before.length;
    const block = before.slice(start, end);
    const at = block.trim() ? nearest(after, block, head, start) : -1;
    if (at >= 0) return 1 + countLines(after, 0, at);
  }
  return Math.min(line, 1 + countLines(after, 0, after.length));
}

/** A range moved with the text, as movedLine moves a line. */
export function movedRange(before: string, after: string, { start, end }: LineRange): LineRange {
  const first = movedLine(before, after, start);
  return { start: first, end: Math.max(first, movedLine(before, after, end)) };
}

/** Whether a range still reads the same where movedRange puts it. */
export function sameLines(before: string, after: string, range: LineRange): boolean {
  const read = (text: string, { start, end }: LineRange) => {
    const to = text.indexOf("\n", lineStart(text, end));
    return text.slice(lineStart(text, start), to < 0 ? undefined : to);
  };
  const moved = movedRange(before, after, range);
  return moved.end - moved.start === range.end - range.start && read(before, range) === read(after, moved);
}

/** The draft's key for the places of a page's files. */
export const PLACES_KEY = "cf.code";
/** The files whose place a page keeps, the latest read ones. */
const MAX_PLACES = 50;

export function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

/** What a draft keeps under one of the library's keys for a name. */
export function keptFor(draft: unknown, key: string, name: string): Record<string, unknown> | null {
  const all = record(record(draft)?.[key]);
  return all && Object.hasOwn(all, name) ? record(all[name]) : null;
}

/** The draft with that put in it; null when the page keeps something there that is no record. */
export function withKept(draft: unknown, key: string, name: string, value: object): Record<string, unknown> | null {
  const rest = draft === null || draft === undefined ? {} : record(draft);
  if (!rest) return null;
  const others = Object.entries(record(rest[key]) ?? {}).filter(([other]) => other !== name);
  return { ...rest, [key]: Object.fromEntries([...others.slice(1 - MAX_PLACES), [name, value]]) };
}

const isReveal = (value: unknown): value is string | number => typeof value === "string" || typeof value === "number";
/** The last `reveal` that was followed, out of what was kept. */
export const keptReveal = ({ reveal }: Record<string, unknown>): { reveal?: string | number } => (isReveal(reveal) ? { reveal } : {});

/** The place kept for a file in a page's draft. */
export function savedPlace(draft: unknown, name: string): SavedPlace | undefined {
  const p = keptFor(draft, PLACES_KEY, name);
  if (!p || typeof p.line !== "number" || typeof p.offset !== "number" || typeof p.left !== "number") return undefined;
  const { line, offset, left } = p;
  return { line, offset, left, ...keptReveal(p) };
}

/** The draft with a file's place put in it; null when the page keeps something there that is no record. */
export const withPlace = (draft: unknown, name: string, place: SavedPlace): Record<string, unknown> | null => withKept(draft, PLACES_KEY, name, place);
