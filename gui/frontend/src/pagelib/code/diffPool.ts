/**
 * The library's highlighter for diffs: a pool whose workers are slices of the page's own
 * thread. A small diff is highlighted when it is first drawn, so it does not show plain. A
 * large one, and the first in a language, shows its text and its added and removed lines at
 * once, and its colours follow. It draws with the slot theme (slotTheme.ts).
 *
 * Every diff it draws needs a `cacheKey` of its own.
 */
import { areLanguagesAttached, getFiletypeFromFileName, getHighlighterIfLoaded, renderDiffWithHighlighter, type FileDiffMetadata } from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { keptLines } from "./carryRows";
import { breakEmptyLines } from "./emptyLines";
import { highlightDiff, paint, piecesOf, type Node, type Pieces } from "./highlightDiff";
import { quickly, SliceWorker } from "./highlightSlices";
import { SLOT_THEME } from "./slotTheme";

/**
 * Characters to highlight, on both sides together, above which a diff is large: a quarter of
 * a second in the app's web view. As many are highlighted at once in one turn, however many
 * small diffs come to be drawn in it.
 */
export const LARGE_DIFF = 30_000;
/**
 * How long a small diff may hold up the page for expressions of its language that no text was
 * matched with yet. A language's first are more than a second for TypeScript, and the first
 * diff in it gets its colours after its text as a large one does.
 */
const COMPILE_MS = 50;
/** The library leaves a longer line plain (its `tokenizeMaxLineLength`). */
const HIGHLIGHTED_LINE = 1000;
/** Large diffs whose rows are kept for when they are shown again, and characters of small ones. */
const KEPT = 4;
const KEPT_SMALL = 10 * LARGE_DIFF;

type Instance = Parameters<WorkerPoolManager["highlightDiffAST"]>[0];
type Result = NonNullable<ReturnType<WorkerPoolManager["getDiffResultCache"]>>;
/** Colours known before a diff is highlighted, by line. */
interface Known {
  additions: (Pieces | undefined)[];
  deletions: (Pieces | undefined)[];
}

/** Characters to highlight in a diff; it stops counting past LARGE_DIFF. */
function workOf(diff: FileDiffMetadata): number {
  let work = 0;
  for (const side of [diff.additionLines, diff.deletionLines]) {
    for (const line of side) {
      if (line.length <= HIGHLIGHTED_LINE) work += line.length;
      if (work > LARGE_DIFF) return work;
    }
  }
  return work;
}

/** Whether a diff's colours come after its text. */
export const isLarge = (diff: FileDiffMetadata): boolean => workOf(diff) > LARGE_DIFF;

/** The colours that a side's lines had before it changed, for those that stayed. */
function carried(colours: (line: number) => Pieces | undefined, before: readonly string[], after: readonly string[]): (Pieces | undefined)[] {
  return keptLines(before, after).map((was) => (was < 0 ? undefined : colours(was)));
}

/** What the library appends to the key of a patch's diff once it has the whole files. */
const WHOLE = ":hydrated";

export class DiffPool extends WorkerPoolManager {
  /** The diff each view waits for. The library does not say when it stops waiting for one. */
  readonly #waiting = new Map<Instance, FileDiffMetadata>();
  readonly #primed = new Set<FileDiffMetadata>();
  readonly #small = new Map<string, { result: Result; work: number }>();
  readonly #known = new WeakMap<FileDiffMetadata, Known>();
  /** Characters highlighted at once in this turn of the event loop. */
  #spent = 0;

  constructor() {
    const isWanted = (diff: FileDiffMetadata) => this.#primed.has(diff) || [...this.#waiting.values()].includes(diff);
    super(
      { workerFactory: () => new SliceWorker(() => undefined, () => false, { highlight: highlightDiff, isWanted }) as unknown as Worker, poolSize: 4, totalASTLRUCacheSize: KEPT },
      { theme: SLOT_THEME },
    );
  }

  override highlightDiffAST(instance: Instance, diff: FileDiffMetadata): void {
    this.#waiting.set(instance, diff);
    super.highlightDiffAST(instance, diff);
  }

  override cleanUpTasks(instance: Parameters<WorkerPoolManager["cleanUpTasks"]>[0]): void {
    this.#waiting.delete(instance as Instance);
    super.cleanUpTasks(instance);
  }

  /** The library calls this when a patch's hunk was expanded and it has the whole files, in `diff`'s place. */
  override async primeDiffHighlightCache(diff: FileDiffMetadata): Promise<void> {
    this.#keepHunks(diff);
    this.#primed.add(diff);
    // It waits 300 ms at most, and the view that shows the diff takes over.
    setTimeout(() => this.#primed.delete(diff), 1000);
    await super.primeDiffHighlightCache(diff);
  }

  /** A small diff is highlighted here, where the library looks for a finished one before it draws. */
  override getDiffResultCache(diff: FileDiffMetadata): Result | undefined {
    const done = super.getDiffResultCache(diff);
    const key = diff.cacheKey;
    if (done || key === undefined || !this.isInitialized()) return done;
    const known = this.#small.get(key);
    if (known) {
      this.#small.delete(key);
      this.#small.set(key, known);
      return known.result;
    }
    const highlighter = getHighlighterIfLoaded();
    const work = workOf(diff);
    if (!highlighter || this.#spent + work > LARGE_DIFF) return undefined;
    const langs = [diff.name, diff.prevName ?? diff.name].map((name) => diff.lang ?? getFiletypeFromFileName(name)).filter((lang) => lang !== "text");
    if (langs.length === 0 || !areLanguagesAttached(langs)) return undefined;
    if (this.#spent === 0) setTimeout(() => (this.#spent = 0), 0);
    const options = this.getDiffRenderOptions();
    const rendered = quickly(langs.map((lang) => highlighter.getLanguage(lang)), () => renderDiffWithHighlighter(diff, highlighter, options), COMPILE_MS);
    // Nor another one in this turn.
    this.#spent = rendered ? this.#spent + work : Infinity;
    if (!rendered) return undefined;
    const result = { result: rendered, options };
    this.#small.set(key, { result, work });
    let kept = 0;
    for (const [other, one] of [...this.#small].reverse()) {
      kept += one.work;
      if (kept > KEPT_SMALL) this.#small.delete(other);
    }
    return result;
  }

  override getPlainDiffAST(...args: Parameters<WorkerPoolManager["getPlainDiffAST"]>): ReturnType<WorkerPoolManager["getPlainDiffAST"]> {
    const drawn = super.getPlainDiffAST(...args);
    if (!drawn) return drawn;
    breakEmptyLines(drawn.code.additionLines);
    breakEmptyLines(drawn.code.deletionLines);
    const known = this.#known.get(args[0]);
    if (!known) return drawn;
    drawn.code.additionLines.forEach((row, line) => {
      paint(row, known.additions[line]);
    });
    drawn.code.deletionLines.forEach((row, line) => {
      paint(row, known.deletions[line]);
    });
    return drawn;
  }

  /** `next` is about to show in `previous`' place: lines that stayed keep their colours while it is highlighted. */
  carryColours(previous: FileDiffMetadata, next: FileDiffMetadata): void {
    const colours = this.#coloursOf(previous);
    if (!colours || workOf(next) <= LARGE_DIFF) return;
    this.#known.set(next, { additions: carried(colours.additions, previous.additionLines, next.additionLines), deletions: carried(colours.deletions, previous.deletionLines, next.deletionLines) });
  }

  #coloursOf(diff: FileDiffMetadata): { additions: (line: number) => Pieces | undefined; deletions: (line: number) => Pieces | undefined } | null {
    const code = this.#finished(diff.cacheKey)?.result.code;
    if (code) return { additions: (line) => piecesOf(code.additionLines[line]), deletions: (line) => piecesOf(code.deletionLines[line]) };
    const known = this.#known.get(diff);
    return known ? { additions: (line) => known.additions[line], deletions: (line) => known.deletions[line] } : null;
  }

  #finished(key: string | undefined): Result | undefined {
    return key === undefined ? undefined : (this.inspectCaches().diffCache.get(key) ?? this.#small.get(key)?.result);
  }

  /** A patch's hunks keep their colours when the whole files come: their lines, one after the other in the patch, are now where they are in the files. */
  #keepHunks(diff: FileDiffMetadata): void {
    const code = diff.cacheKey?.endsWith(WHOLE) ? this.#finished(diff.cacheKey.slice(0, -WHOLE.length))?.result.code : undefined;
    if (!code) return;
    const known: Known = { additions: [], deletions: [] };
    let addition = 0;
    let deletion = 0;
    const take = (rows: Node[], from: number, to: (Pieces | undefined)[], at: number, lines: number) => {
      for (let i = 0; i < lines; i++) to[at + i] = piecesOf(rows[from + i]);
    };
    for (const hunk of diff.hunks) {
      take(code.additionLines, addition, known.additions, hunk.additionLineIndex, hunk.additionCount);
      take(code.deletionLines, deletion, known.deletions, hunk.deletionLineIndex, hunk.deletionCount);
      addition += hunk.additionCount;
      deletion += hunk.deletionCount;
    }
    this.#known.set(diff, known);
  }
}
