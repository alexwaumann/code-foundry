/**
 * The comparison behind a diff of two texts, in slices. @pierre/diffs makes one in a single
 * go (`parseDiffFromFile`) with the `diff` package, which compares strings and makes an object
 * for every step: 3,000 changed lines in a file of 30,000 took 3.3 s in the app's web view,
 * and 6,000 changed lines of 6,000 5.7 s. This takes the same steps on numbers, one for each
 * different line, so it comes to the same diff, about ten times sooner, and it can stop
 * between any two of them.
 */
import { processFile, type FileContents, type FileDiffMetadata } from "@pierre/diffs";
import { SLICE_MS } from "./turns";

/** Unchanged lines the library draws around a change. */
const CONTEXT = 4;
/** Steps between two looks at the clock. */
const STEPS = 20_000;
/**
 * Steps after which the comparison takes the best it has and goes on from there, so two texts
 * with nothing in common are still compared in seconds and in 32 MB. It is past 20,000
 * changed lines; below it the diff is the library's own.
 */
const MAX_STEPS = 2 ** 28;

/** Lines that changed: [from, to) of the old text became [from, to) of the new. */
type Change = [oldFrom: number, oldTo: number, newFrom: number, newTo: number];

/** A text's lines as numbers: the same line is the same number, its line break included. */
function* numbered(text: string, ids: Map<string, number>, clock: () => boolean): Generator<undefined, Int32Array> {
  const lines: number[] = [];
  for (let from = 0; from < text.length; ) {
    const nl = text.indexOf("\n", from);
    const to = nl < 0 ? text.length : nl + 1;
    const line = text.slice(from, to);
    let id = ids.get(line);
    if (id === undefined) ids.set(line, (id = ids.size));
    lines.push(id);
    from = to;
    if (lines.length % 1000 === 0 && clock()) yield;
  }
  return Int32Array.from(lines);
}

/** A path that does not exist. */
const NONE = -2;
/** Bits in one piece of a search's record. */
const PIECE = 2 ** 23;
const NO_PIECE = new Uint8Array(0);

/**
 * One search for the shortest way from one list of numbers to another: Myers', with the
 * `diff` package's choice between two ways as short (diffWithOptionsObj in its base.js, whose
 * names these are). Its steps are in a method of their own, and not in the generator that
 * stops between them, which WebKit runs ten times slower.
 */
class Search {
  readonly #old: Int32Array;
  readonly #new: Int32Array;
  /** By diagonal, from `#zero`: how far in the old text the best way on it has come. */
  readonly #furthest: Int32Array;
  readonly #zero: number;
  #min = -Infinity;
  #max = Infinity;
  /** A bit for each step, whether it added a line or removed one, and each row's first step and diagonal. */
  readonly #pieces: Uint8Array[] = [];
  readonly #rows: { at: number; low: number }[] = [];
  steps = 0;
  /** The diagonal both texts ended on. */
  end: number | null = null;

  constructor(old: Int32Array, neu: Int32Array) {
    this.#old = old;
    this.#new = neu;
    this.#zero = old.length + neu.length + 1;
    this.#furthest = new Int32Array(2 * this.#zero + 1).fill(NONE);
    const at = this.#follow(-1, 0);
    this.#furthest[this.#zero] = at;
    if (at + 1 >= old.length && at + 1 >= neu.length) this.end = 0;
  }

  /** Takes a way past the lines both sides have next; its new place in the old text. */
  #follow(from: number, k: number): number {
    const old = this.#old;
    const neu = this.#new;
    let at = from;
    while (at + 1 < old.length && at - k + 1 < neu.length && old[at + 1] === neu[at - k + 1]) at++;
    return at;
  }

  /** Looks one edit further on each diagonal, and goes on until `enough` steps or the end. */
  run(enough: number): void {
    const old = this.#old;
    const neu = this.#new;
    const oldLen = old.length;
    const newLen = neu.length;
    const furthest = this.#furthest;
    const zero = this.#zero;
    const stop = this.steps + enough;
    while (this.end === null && this.steps < stop) {
      const edits = this.#rows.length + 1;
      const low = Math.max(this.#min, -edits);
      let step = this.steps;
      this.#rows.push({ at: step, low });
      let piece = this.#pieces[Math.floor(step / PIECE)] ?? NO_PIECE;
      for (let k = low; k <= this.#max && k <= edits; k += 2) {
        if (step % PIECE === 0) this.#pieces.push((piece = new Uint8Array(PIECE / 8)));
        const bit = step++ % PIECE;
        const remove = furthest[zero + k - 1] ?? NONE;
        const add = furthest[zero + k + 1] ?? NONE;
        furthest[zero + k - 1] = NONE;
        const canAdd = add !== NONE && add >= k && add - k < newLen;
        const canRemove = remove !== NONE && remove + 1 < oldLen;
        if (!canAdd && !canRemove) {
          furthest[zero + k] = NONE;
          continue;
        }
        let at = remove + 1;
        if (!canRemove || (canAdd && remove < add)) {
          at = add;
          piece[bit >> 3] = (piece[bit >> 3] ?? 0) | (1 << (bit & 7));
        }
        // #follow, written out: the search spends its time here.
        while (at + 1 < oldLen && at - k + 1 < newLen && old[at + 1] === neu[at - k + 1]) at++;
        furthest[zero + k] = at;
        const oldDone = at + 1 >= oldLen;
        const newDone = at - k + 1 >= newLen;
        if (oldDone && newDone) {
          this.end = k;
          break;
        }
        if (oldDone && k - 1 < this.#max) this.#max = k - 1;
        if (newDone && k + 1 > this.#min) this.#min = k + 1;
      }
      this.steps = step;
    }
  }

  /** The diagonal of the way that has come furthest through both texts. */
  best(): number {
    let best = 0;
    let far = -Infinity;
    const edits = this.#rows.length;
    for (let k = -edits; k <= edits; k += 2) {
      const at = this.#furthest[this.#zero + k] ?? NONE;
      if (at === NONE || 2 * at - k <= far) continue;
      far = 2 * at - k;
      best = k;
    }
    return best;
  }

  /** What changes on the way to diagonal `to`, and where in the texts that way has come to. */
  way(to: number): { changes: Change[]; oldAt: number; newAt: number } {
    // Back from its end for its edits, then along it from its start: what is not an edit is
    // what both sides had next.
    const added = new Uint8Array(this.#rows.length);
    let k = to;
    let d = added.length;
    for (const { at, low } of [...this.#rows].reverse()) {
      const step = at + (k - low) / 2;
      const add = ((this.#pieces[Math.floor(step / PIECE)]?.[(step % PIECE) >> 3] ?? 0) >> (step & 7)) & 1;
      added[--d] = add;
      k += add ? 1 : -1;
    }
    const changes: Change[] = [];
    let oldAt = this.#follow(-1, 0) + 1;
    let newAt = oldAt;
    for (const add of added) {
      const last = changes.at(-1);
      const change = last?.[1] === oldAt && last[3] === newAt ? last : ([oldAt, oldAt, newAt, newAt] satisfies Change);
      if (change !== last) changes.push(change);
      if (add) change[3] = ++newAt;
      else change[1] = ++oldAt;
      const diagonal = oldAt - newAt;
      oldAt = this.#follow(oldAt - 1, diagonal) + 1;
      newAt = oldAt - diagonal;
    }
    return { changes, oldAt, newAt };
  }
}

/** What changed between two lists of numbers. */
export function* changesOf(old: Int32Array, neu: Int32Array, clock: () => boolean, maxSteps = MAX_STEPS): Generator<undefined, Change[]> {
  const changes: Change[] = [];
  for (let oldBase = 0, newBase = 0; oldBase < old.length || newBase < neu.length; ) {
    const search = new Search(old.subarray(oldBase), neu.subarray(newBase));
    while (search.end === null && search.steps < maxSteps) {
      search.run(Math.min(STEPS, maxSteps));
      if (clock()) yield;
    }
    const way = search.way(search.end ?? search.best());
    for (const [a, b, c, d] of way.changes) {
      const last = changes.at(-1);
      // Where one search was given up and the next began.
      if (last?.[1] === oldBase + a && last[3] === newBase + c) {
        last[1] = oldBase + b;
        last[3] = newBase + d;
      } else changes.push([oldBase + a, oldBase + b, newBase + c, newBase + d]);
    }
    oldBase += way.oldAt;
    newBase += way.newAt;
  }
  return changes;
}

const NO_BREAK = "\\ No newline at end of file\n";

/**
 * The changes as a patch for the library to read. It takes the lines of a whole file's diff
 * from the file, so all that is here of one is its sign.
 */
function patchOf(changes: readonly Change[], oldLines: number, newLines: number, oldCut: boolean, newCut: boolean): string {
  const hunks: string[] = [];
  for (let i = 0, first = changes[0]; first; first = changes[i]) {
    const [oldFrom, , newFrom] = first;
    const before = Math.min(CONTEXT, oldFrom);
    let body = " \n".repeat(before);
    let oldAt = oldFrom;
    let newAt = newFrom;
    for (let change: Change | undefined = first; change; change = changes[++i]) {
      const [a, b, c, d] = change;
      // So near the change before it that the two are one hunk.
      if (a - oldAt > CONTEXT * 2) break;
      body += `${" \n".repeat(a - oldAt)}${"-\n".repeat(b - a)}${oldCut && b === oldLines && b > a ? NO_BREAK : ""}${"+\n".repeat(d - c)}${newCut && d === newLines && d > c ? NO_BREAK : ""}`;
      oldAt = b;
      newAt = d;
    }
    const after = Math.min(CONTEXT, oldLines - oldAt);
    body += " \n".repeat(after);
    if (oldCut && after > 0 && oldAt + after === oldLines) body += NO_BREAK;
    const range = (from: number, to: number) => `${String(to === from ? from : from + 1)},${String(to - from)}`;
    hunks.push(`@@ -${range(oldFrom - before, oldAt + after)} +${range(newFrom - before, newAt + after)} @@\n${body}`);
  }
  return hunks.join("");
}

let made = 0;

/** A key for a diff that was just made or read: the highlighter (diffPool.ts) knows one diff from another by it. */
export function diffKey(): string {
  return `diff-${String(++made)}`;
}

/** `compareSides` in one go, for texts known to be short. */
export function compareNow(oldFile: FileContents | null, newFile: FileContents): FileDiffMetadata {
  const steps = compareSides(oldFile, newFile, diffKey());
  for (let step = steps.next(); ; step = steps.next()) if (step.done) return step.value;
}

/**
 * The library's diff of two texts (`parseDiffFromFile`; null for a file that was not there).
 * Each `next()` does one slice and the last returns it.
 */
export function* compareSides(oldFile: FileContents | null, newFile: FileContents, cacheKey: string, now: () => number = () => performance.now()): Generator<undefined, FileDiffMetadata> {
  let start = now();
  const clock = () => now() - start >= SLICE_MS;
  // Each yield starts the next slice's time.
  const timed = function* <T>(steps: Generator<undefined, T>): Generator<undefined, T> {
    for (let step = steps.next(); ; step = steps.next()) {
      if (step.done) return step.value;
      yield;
      start = now();
    }
  };
  const oldText = oldFile?.contents ?? "";
  const newText = newFile.contents;
  const ids = new Map<string, number>();
  const old = yield* timed(numbered(oldText, ids, clock));
  const neu = yield* timed(numbered(newText, ids, clock));
  ids.clear();
  const changes = yield* timed(changesOf(old, neu, clock));
  const patch = patchOf(changes, old.length, neu.length, oldText !== "" && !oldText.endsWith("\n"), newText !== "" && !newText.endsWith("\n"));
  yield;
  const renamed = oldFile !== null && oldFile.name !== newFile.name;
  const diff = processFile(`--- ${oldFile ? "a" : "/dev/null"}\n+++ ${renamed ? "b" : "a"}\n${patch}`, { cacheKey, oldFile: oldFile ?? { name: "/dev/null", contents: "" }, newFile });
  if (!diff) throw new Error("the library read no diff");
  diff.name = newFile.name;
  if (oldFile === null) {
    diff.type = "new";
    diff.prevName = undefined;
  } else if (diff.prevName !== undefined) diff.prevName = oldFile.name;
  if (newFile.lang !== undefined) diff.lang = newFile.lang;
  return diff;
}
