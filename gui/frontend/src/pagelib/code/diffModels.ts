/**
 * What `Diff` draws of each file: the diff of its two sides, or what its patch says. Files are
 * read one after another, in slices (turns.ts), and one that changed shows its last diff until
 * the next is there.
 */
import { areLanguagesAttached, getFiletypeFromFileName, preloadHighlighter, type FileDiffMetadata } from "@pierre/diffs";
import { hasLongLine } from "@/components/code/longLines";
import { fileOf } from "@/components/files/previews/patch";
import type { DiffFile } from "../Diff";
import { compareSides, diffKey } from "./compareSides";
import { isLarge } from "./diffPool";
import { sectionsOf } from "./patchFiles";
import { SLOT_THEME } from "./slotTheme";
import { atOnce, inTurns } from "./turns";

/** Files with a diff longer than this start folded, as in the app: a lockfile, generated code. */
export const FOLDED_OVER = 1500;
/** How long files may hold up the render that brings them. Most are done well within. */
const AT_ONCE_MS = 50;
/** How often files that come after that are shown. */
const TELL_MS = 100;
/** How long a small diff waits for its language to load. Most still need their first text to be coloured later (diffPool.ts). */
const LANGUAGE_MS = 1000;

export interface Drawn {
  /** The file as it was given, with the contents that `diff` is of. */
  of: DiffFile;
  diff: FileDiffMetadata;
  /** Rows in one column. None: there is only `note` to show. */
  rows: number;
  added: number;
  deleted: number;
  note: string | null;
  /** A part of the patch that could not be read. */
  problem: string | null;
  /** It has a line too long to wrap. */
  long: boolean;
}

export interface DiffEntry {
  /** The path. A patch of several commits can have one twice. */
  id: string;
  /** The file as it was last given. */
  file: DiffFile;
  /** Null until it has been read. */
  drawn: Drawn | null;
  /** `drawn` is of the contents that `file` has now. */
  current: boolean;
  /** Long enough to start folded. As it was when that was first known, so that it never folds under the reader. */
  long: boolean | null;
  /** Stands for `drawn.diff` until there is one. */
  empty: FileDiffMetadata;
}

const hasContents = (file: DiffFile) => !file.binary && (file.patch !== undefined || file.base !== undefined && file.head !== undefined);

function sameContents(a: DiffFile, b: DiffFile): boolean {
  return a === b || (a.path === b.path && a.oldPath === b.oldPath && a.status === b.status && !a.binary === !b.binary && a.baseMode === b.baseMode && a.headMode === b.headMode && a.patch === b.patch && a.base === b.base && a.head === b.head);
}

/** What became of a file's mode, as in "100644 → 100755". Null if it is the same. */
export const modeOf = ({ baseMode, headMode }: { baseMode?: string | undefined; headMode?: string | undefined }): string | null => (baseMode && headMode && baseMode !== headMode ? `${baseMode} → ${headMode}` : null);

/** A file whose sides are the same, or that has no lines. */
function nothingIn(file: DiffFile): string {
  if (file.status === "renamed" || file.status === "copied") return "Contents unchanged";
  if (file.base === null) return "Empty file";
  if (file.head === null) return "Was empty";
  const mode = modeOf(file);
  if (mode) return `Mode ${mode}`;
  return "No changes in the contents";
}

function* readFile(file: DiffFile): Generator<undefined, Drawn> {
  if (file.patch !== undefined) {
    const section = sectionsOf(file.patch)[0];
    const read = section && fileOf(section.text, section.git, "");
    yield;
    if (!read?.fileDiff) return { of: file, diff: emptyDiff(file.path), rows: 0, added: 0, deleted: 0, note: read?.note ?? "Nothing here reads as a diff", problem: null, long: false };
    const { fileDiff: diff, lines: rows, added, deleted, note, problem } = read;
    return { of: file, diff, rows, added, deleted, note, problem, long: hasLongLine(file.patch) };
  }
  const base = file.base ?? null;
  const head = file.head ?? "";
  const diff = yield* compareSides(base === null ? null : { name: file.oldPath ?? file.path, contents: base }, { name: file.path, contents: head }, diffKey());
  let rows = 0;
  let added = 0;
  let deleted = 0;
  for (const hunk of diff.hunks) {
    rows += hunk.unifiedLineCount;
    added += hunk.additionLines;
    deleted += hunk.deletionLines;
  }
  return { of: file, diff, rows, added, deleted, note: rows === 0 ? nothingIn(file) : null, problem: null, long: hasLongLine(head) || hasLongLine(base ?? "") };
}

function emptyDiff(name: string): FileDiffMetadata {
  return { name, type: "change", hunks: [], splitLineCount: 0, unifiedLineCount: 0, isPartial: true, deletionLines: [], additionLines: [] };
}

const languages = (diff: FileDiffMetadata) => [...new Set([diff.name, diff.prevName ?? diff.name].map((name) => getFiletypeFromFileName(name)))].filter((lang) => lang !== "text");
/** It has no colours to wait for. */
export const isPlain = (diff: FileDiffMetadata): boolean => languages(diff).length === 0;

/** The languages of a diff that are not loaded yet. */
const missing = (diff: FileDiffMetadata) => languages(diff).filter((lang) => !areLanguagesAttached([lang]));

/** A small diff whose colours would come a moment after its text. */
const waits = ({ diff, rows }: Drawn) => rows > 0 && !isLarge(diff) && missing(diff).length > 0;

function loaded(diff: FileDiffMetadata): Promise<unknown> {
  // One that does not load leaves the text plain.
  return Promise.race([preloadHighlighter({ themes: [SLOT_THEME], langs: missing(diff) }).catch(() => undefined), new Promise((done) => { setTimeout(done, LANGUAGE_MS); })]);
}

type Steps = Generator<undefined, Drawn>;

export class DiffModels {
  #entries: readonly DiffEntry[] = [];
  /** The files to read, by entry id. */
  #steps = new Map<string, Steps>();
  #reading = false;
  #tell: () => void = () => undefined;

  readonly get = (): readonly DiffEntry[] => this.#entries;

  readonly subscribe = (tell: () => void): (() => void) => {
    this.#tell = tell;
    return () => { this.#tell = () => undefined; };
  };

  /** Takes another list of files, and reads those that are short at once. */
  update(files: readonly DiffFile[]): readonly DiffEntry[] {
    const before = new Map(this.#entries.map((entry) => [entry.id, entry]));
    const steps = new Map<string, Steps>();
    const ids = new Map<string, number>();
    const entries = files.map((file): DiffEntry => {
      const nth = ids.get(file.path) ?? 0;
      ids.set(file.path, nth + 1);
      const id = nth === 0 ? file.path : `${file.path}\n${String(nth)}`;
      const last = before.get(id);
      if (last?.file === file) {
        const going = this.#steps.get(id);
        if (going) steps.set(id, going);
        return last;
      }
      const counted = file.added === undefined || file.deleted === undefined ? null : file.added + file.deleted > FOLDED_OVER;
      const entry = { id, file, long: last?.long ?? counted, empty: last?.empty ?? emptyDiff(file.path) };
      if (!hasContents(file)) return { ...entry, drawn: null, current: false };
      if (last?.drawn && sameContents(last.drawn.of, file)) return { ...entry, drawn: last.drawn, current: true };
      const going = last && sameContents(last.file, file) ? this.#steps.get(id) : undefined;
      steps.set(id, going ?? readFile(file));
      return { ...entry, drawn: last?.drawn ?? null, current: false };
    });
    if (entries.length === this.#entries.length && entries.every((entry, i) => entry === this.#entries[i])) return this.#entries;
    this.#entries = entries;
    this.#steps = steps;
    const start = performance.now();
    for (const [id, file] of steps) {
      const left = AT_ONCE_MS - (performance.now() - start);
      const done = left > 0 ? atOnce(file, left) : null;
      if (!done) break;
      if (waits(done.value)) steps.set(id, finished(done.value));
      else this.#put(id, done.value);
    }
    return this.#entries;
  }

  #put(id: string, drawn: Drawn) {
    this.#steps.delete(id);
    this.#entries = this.#entries.map((entry) => (entry.id === id ? { ...entry, drawn, current: true, long: entry.long ?? drawn.rows > FOLDED_OVER } : entry));
  }

  /** Reads the files that `update` left, one after another. */
  async read(): Promise<void> {
    if (this.#reading) return;
    this.#reading = true;
    let told = performance.now();
    for (let next = this.#first(); next; next = this.#first()) {
      const [id, steps] = next;
      const wanted = () => this.#steps.get(id) === steps;
      const drawn = await inTurns(steps, wanted);
      if (drawn && waits(drawn)) await loaded(drawn.diff);
      if (!drawn || !wanted()) continue;
      this.#put(id, drawn);
      if (this.#steps.size > 0 && performance.now() - told < TELL_MS) continue;
      told = performance.now();
      this.#tell();
    }
    this.#reading = false;
  }

  #first(): [string, Steps] | undefined {
    return this.#steps.entries().next().value;
  }
}

/** What was read already, in a file's place. */
function* finished(drawn: Drawn): Steps {
  yield;
  return drawn;
}
