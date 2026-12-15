/**
 * The highlighter behind a page's Code and the app's large files. @pierre/diffs highlights a
 * whole file in one go on the thread that draws the page, or hands it to a pool of web
 * workers. A plugin page has no worker to give it (its content policy has no source for one),
 * and in the app a real one was no better: it loads the highlighter a second time, and taking
 * its finished rows blocked the window for longer than any slice. So this is a worker in shape
 * only: it answers the pool's messages from the page's own thread, a few milliseconds of lines
 * at a time, and the page draws and takes input between them.
 *
 * The pool shows a new file as plain text at once and puts the colours in when the answer
 * comes. One that changed has the colours of its old rows until then (carryRows.ts).
 */
import { DEFAULT_TOKENIZE_MAX_LENGTH, getFiletypeFromFileName, getSharedHighlighter, renderFileWithHighlighter, type DiffsHighlighter, type FileContents } from "@pierre/diffs";
import type { WorkerPoolManager, WorkerRequest, WorkerResponse } from "@pierre/diffs/worker";
import { inTurns, SLICE_MS } from "./turns";

type RenderedFile = ReturnType<typeof renderFileWithHighlighter>;
type RenderOptions = Parameters<typeof renderFileWithHighlighter>[2];
type GrammarState = ReturnType<DiffsHighlighter["getLastGrammarState"]>;

/** The offset after the line break that ends `lines` more lines from `from`, or the text's end. */
function afterLines(text: string, from: number, lines: number): number {
  let at = from;
  for (let n = 0; n < lines; n++) {
    const nl = text.indexOf("\n", at);
    if (nl < 0) return text.length;
    at = nl + 1;
  }
  return at;
}

interface Scanner {
  findNextMatchSync: (text: string, from: number) => unknown;
}
/** A grammar as far as it is used here: it makes the scanners its rules are matched with. */
interface Grammar {
  createOnigScanner?: (patterns: string[]) => Scanner;
}

/** Thrown out of a slice that came to patterns no line was matched with before. */
class Unprepared extends Error {
  readonly patterns: string[];
  constructor(patterns: string[]) {
    super("patterns not prepared");
    this.patterns = patterns;
  }
}

const prepared = new Set<string>();
const makers = new WeakMap<Grammar, NonNullable<Grammar["createOnigScanner"]>>();
/** A slice is running. The grammar is everyone's: outside a slice it makes its scanners as always. */
let slicing = false;

/**
 * A grammar's first line is matched with some 150 regular expressions, which WebKit compiles
 * on first use: half a second for TypeScript, in the middle of one line. So a slice that needs
 * new ones stops, they are compiled a few at a time, and the slice is done again.
 */
function scannersOf(grammar: Grammar): NonNullable<Grammar["createOnigScanner"]> | undefined {
  const known = makers.get(grammar);
  if (known || !grammar.createOnigScanner) return known;
  const make = grammar.createOnigScanner.bind(grammar);
  makers.set(grammar, make);
  grammar.createOnigScanner = (patterns) => {
    if (!slicing) return make(patterns);
    const missing = patterns.filter((p) => !prepared.has(p));
    if (missing.length > 0) throw new Unprepared(missing);
    return make(patterns);
  };
  return make;
}

function* prepare(patterns: readonly string[], make: NonNullable<Grammar["createOnigScanner"]>, now: () => number): Generator<undefined, void> {
  let start = now();
  for (const pattern of patterns) {
    prepared.add(pattern);
    try {
      make([pattern]).findNextMatchSync("", 0);
    } catch {
      // The slice meets it again, and says what is wrong.
    }
    if (now() - start < SLICE_MS) continue;
    yield;
    start = now();
  }
}

/** Highlights `file` in slices; each `next()` does one and the last returns the rendered file. */
export function* highlightFile(file: FileContents, highlighter: DiffsHighlighter, options: RenderOptions, now: () => number = () => performance.now()): Generator<undefined, RenderedFile> {
  const text = file.contents;
  let state: GrammarState | undefined;
  // The library's own function does each slice, so a row is made as the app's is; only the
  // grammar's state goes in and comes out.
  const resumed = {
    getTheme: highlighter.getTheme,
    codeToHast(code: string, config: Parameters<DiffsHighlighter["codeToHast"]>[1]) {
      const root = highlighter.codeToHast(code, state ? { ...config, grammarState: state } : config);
      state = highlighter.getLastGrammarState(root);
      return root;
    },
  } as unknown as DiffsHighlighter;
  const make = scannersOf(highlighter.getLanguage(file.lang ?? getFiletypeFromFileName(file.name)) as Grammar);
  let done: RenderedFile | undefined;
  // One at first: a grammar's first line costs the most. Then as many as the last slice's time allows.
  let lines = 1;
  for (let from = 0; ; ) {
    const start = now();
    const to = afterLines(text, from, lines);
    // Without the line break that ends it, or the slice would end in an empty line of its own.
    const last = to >= text.length;
    const end = last ? to : text.endsWith("\r\n", to) ? to - 2 : to - 1;
    let part: RenderedFile;
    slicing = true;
    try {
      part = renderFileWithHighlighter({ ...file, contents: text.slice(from, end) }, resumed, options);
    } catch (error) {
      if (!(error instanceof Unprepared) || !make) throw error;
      // Before the thread goes back to the page, whose own highlighting may come next.
      slicing = false;
      yield* prepare(error.patterns, make, now);
      continue;
    } finally {
      slicing = false;
    }
    if (!done) done = part;
    else {
      for (const row of part.code) {
        if (row.type === "element") {
          row.properties["data-line"] = done.code.length + 1;
          row.properties["data-line-index"] = done.code.length;
        }
        done.code.push(row);
      }
    }
    if (last) return done;
    from = to;
    const took = Math.max(now() - start, 0.5);
    lines = Math.max(1, Math.min(lines * 2, Math.round((lines * SLICE_MS) / took)));
    yield;
  }
}

/** The files a page's view shows or is about to. The pool does not say when it stops waiting for one. */
export const wanted = new Set<FileContents>();

/** Resolves once `pool` has highlighted a file, or will not. The file must be wanted until then. */
export async function prime(pool: WorkerPoolManager, file: FileContents): Promise<void> {
  let lines = 0;
  for (let at = file.contents.indexOf("\n"); at >= 0; at = file.contents.indexOf("\n", at + 1)) lines++;
  // The library draws a file this long as plain text.
  if (lines >= DEFAULT_TOKENIZE_MAX_LENGTH) return;
  await pool.primeFileHighlightCache(file).catch(() => undefined);
}

/** A `Worker` for the library's pool that works on the page's own thread. */
export class SliceWorker extends EventTarget {
  #options: RenderOptions | undefined;
  #ended = false;
  readonly #finish: (rows: RenderedFile["code"]) => void;
  readonly #isWanted: (file: FileContents) => boolean;

  /** `finish` gets a file's rows before they are drawn; a file no longer `isWanted` is given up. */
  constructor(finish: (rows: RenderedFile["code"]) => void, isWanted: (file: FileContents) => boolean = (file) => wanted.has(file)) {
    super();
    this.#finish = finish;
    this.#isWanted = isWanted;
  }

  postMessage(request: WorkerRequest): void {
    void this.#answer(request).catch((error: unknown) => {
      this.#send({ type: "error", id: request.id, error: error instanceof Error ? error.message : String(error) });
    });
  }

  terminate(): void {
    this.#ended = true;
  }

  #send(response: WorkerResponse): void {
    if (!this.#ended) this.dispatchEvent(new MessageEvent("message", { data: response }));
  }

  async #answer(request: WorkerRequest): Promise<void> {
    const { id } = request;
    const sentAt = Date.now();
    if (request.type === "initialize" || request.type === "set-render-options") {
      this.#options = request.renderOptions;
      // The pool takes an answer only after it has noted the question.
      await Promise.resolve();
      this.#send({ type: "success", requestType: request.type, id, sentAt });
      return;
    }
    const options = this.#options;
    if (request.type !== "file" || !options) throw new Error("pages draw files only");
    const { file } = request;
    const theme = options.theme as string;
    const langs = (request.resolvedLanguages ?? []).map((l) => l.name);
    const highlighter = await getSharedHighlighter({ themes: [theme], langs });
    const result = await inTurns(highlightFile(file, highlighter, options), () => !this.#ended && this.#isWanted(file));
    if (result) this.#finish(result.code);
    // An answer made with other options than the pool's is one it throws away; it only frees
    // this worker.
    this.#send(
      result
        ? { type: "success", requestType: "file", id, result, options, sentAt }
        : { type: "success", requestType: "file", id, result: { code: [], themeStyles: "", baseThemeType: undefined }, options: { ...options, theme: "" }, sentAt },
    );
  }
}
