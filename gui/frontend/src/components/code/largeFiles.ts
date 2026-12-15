/**
 * Files too long to highlight in one go. @pierre/diffs does a whole file at once on the
 * window's thread, about 8 ms for each 1,000 characters in the app's web view: 30,000 lines
 * froze the window for 7 s. These go through the library's worker pool instead, whose workers
 * are slices of this thread (pagelib/code/highlightSlices.ts): the text shows at once and the
 * colours follow. LargeFile.tsx draws them.
 */
import type { FileContents } from "@pierre/diffs";
import { WorkerPoolManager } from "@pierre/diffs/worker";
import { carryRows, keptLines } from "@/pagelib/code/carryRows";
import { breakEmptyLines } from "@/pagelib/code/emptyLines";
import { prime, SliceWorker } from "@/pagelib/code/highlightSlices";
import { SLOT_THEME } from "@/pagelib/code/slotTheme";

/**
 * Characters to highlight above which a file is large: a quarter of a second in the app's web
 * view. Below it the rows come with their colours, and no file flashes from plain to coloured.
 */
export const LARGE_FILE = 30_000;
/** The library leaves a longer line plain (its `tokenizeMaxLineLength`). */
const HIGHLIGHTED_LINE = 1000;
/** Files whose rows are kept, so that coming back to a tab does not highlight its file again. */
const KEPT = 4;

/** Whether `text` has more to highlight than LARGE_FILE; one pass, stopping there. */
export function isLargeFile(text: string): boolean {
  if (text.length <= LARGE_FILE) return false;
  let work = 0;
  for (let start = 0; start < text.length; ) {
    const nl = text.indexOf("\n", start);
    const end = nl < 0 ? text.length : nl;
    if (end - start <= HIGHLIGHTED_LINE) work += end - start;
    if (work > LARGE_FILE) return true;
    start = end + 1;
  }
  return false;
}

const holders = new Map<FileContents, number>();

/** Keeps a file's highlighting going while a view shows it; returns the release. */
export function holdLargeFile(file: FileContents): () => void {
  holders.set(file, (holders.get(file) ?? 0) + 1);
  return () => {
    const n = (holders.get(file) ?? 0) - 1;
    if (n > 0) holders.set(file, n);
    else holders.delete(file);
  };
}

let recent: FileContents[] = [];
let made = 0;

/** The file as the pool takes it: the same text under the same name is one file, whichever view shows it. */
export function largeFile({ name, contents, lang }: FileContents): FileContents {
  const known = [...recent, ...holders.keys()].find((f) => f.name === name && f.lang === lang && f.contents === contents);
  const file = known ?? { name, contents, cacheKey: String(++made), ...(lang !== undefined && { lang }) };
  recent = [file, ...recent.filter((f) => f !== file)].slice(0, KEPT);
  return file;
}

type Drawn = NonNullable<ReturnType<WorkerPoolManager["getFileResultCache"]>>;
export type Rows = Drawn["result"]["code"];

class FilePool extends WorkerPoolManager {
  readonly #lent = new Map<FileContents, Drawn>();
  #priming = false;

  /** Rows the library takes as a file's finished ones, until `endLoan`, while it is still highlighted. */
  lend(file: FileContents, code: Rows): void {
    // Its first row brings what the library notes beside the rows.
    const drawn = this.getPlainFileAST(file, 0, 1);
    if (drawn) this.#lent.set(file, { result: { ...drawn, code }, options: this.getFileRenderOptions() });
  }

  endLoan(file: FileContents): void {
    this.#lent.delete(file);
  }

  override getFileResultCache(file: FileContents): Drawn | undefined {
    return super.getFileResultCache(file) ?? (this.#priming ? undefined : this.#lent.get(file));
  }

  override primeFileHighlightCache(file: FileContents): Promise<void> {
    this.#priming = true;
    try {
      return super.primeFileHighlightCache(file);
    } finally {
      this.#priming = false;
    }
  }

  override getPlainFileAST(...args: Parameters<WorkerPoolManager["getPlainFileAST"]>) {
    const drawn = super.getPlainFileAST(...args);
    if (drawn) breakEmptyLines(drawn.code);
    return drawn;
  }
}

let pool: FilePool | undefined;

/** The app's one pool, made for the first large file. */
export function largeFilePool(): FilePool {
  // Rows as the editor needs them (`useTokenTransformer`): it takes the viewer's over instead
  // of highlighting the file itself, in one go.
  pool ??= new FilePool(
    { workerFactory: () => new SliceWorker(() => undefined, (file) => holders.has(file)) as unknown as Worker, poolSize: 4, totalASTLRUCacheSize: KEPT },
    { theme: SLOT_THEME, useTokenTransformer: true },
  );
  return pool;
}

/** Resolves once the pool can draw: a view that mounts before has no rows for a moment. */
export function largeFilesReady(): Promise<void> {
  return largeFilePool().initialize();
}

/** Resolves once a held file is highlighted, or will not be. */
export function largeFileHighlighted(file: FileContents): Promise<void> {
  return prime(largeFilePool(), file);
}

/** A file's finished rows, while the pool has them. */
export function finishedRows(file: FileContents): Rows | null {
  return largeFilePool().getFileResultCache(file)?.result.code ?? null;
}

const LINE_BREAK = { type: "element" as const, tagName: "br", properties: {}, children: [] };

/**
 * Rows of a view's own for `file`, whose colours are not ready: those of the lines that `from`
 * has too, and plain ones. `colourRows` puts the rest in. The editor takes them over, so an
 * empty line has the element it wants there.
 */
export function ownRows(file: FileContents, from: { rows: Rows; contents: string } | null): Rows {
  return carryRows(from?.rows ?? [], from?.contents ?? "", file.contents).map((row, at) => {
    if (row.type !== "element") return row;
    const [first] = row.children;
    const empty = row.children.length === 1 && first?.type === "text" && first.value === "\n";
    // The editor numbers the rows it has again in place.
    return { ...row, properties: { ...row.properties, "data-line": at + 1, "data-line-index": at }, children: empty ? [LINE_BREAK] : row.children };
  });
}

/** Puts the colours of `done`, whose rows are finished, into a view's own rows for `file`. A row the editor has made since is another one, and stays. */
export function colourRows(rows: Rows, file: FileContents, done: FileContents): void {
  const finished = finishedRows(done);
  if (!finished) return;
  keptLines(done.contents.split("\n"), file.contents.split("\n")).forEach((was, at) => {
    const from = finished[was];
    const to = rows[at];
    if (from?.type === "element" && to?.type === "element") to.children = from.children;
  });
}

/**
 * Gives the pool its own copy of a file's rows, for the view that is about to edit the ones it
 * has: the editor numbers them again in place as lines come and go.
 */
export function keepRows(file: FileContents): void {
  const { cacheKey } = file;
  const cached = largeFilePool().getFileResultCache(file);
  if (!cached || cacheKey === undefined) return;
  const code = cached.result.code.map((row) => (row.type === "element" ? { ...row, properties: { ...row.properties } } : row));
  largeFilePool().inspectCaches().fileCache.set(cacheKey, { ...cached, result: { ...cached.result, code } });
}
