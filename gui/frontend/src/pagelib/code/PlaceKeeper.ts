import { DIFFS_TAG_NAME, type File as LibraryFile, type VirtualizedFile } from "@pierre/diffs";
import { topLineOf, type LineRow } from "./topLine";
import { movedLine, type Place, type SavedPlace } from "./place";

/** Where a revealed line lands: a third down, as in the app. */
const LINE_AT = 1 / 3;
/** How long a line may take to get to its place: the rows around it are drawn and measured on the way. */
const HOLD_MS = 1500;
/** Frames in a row with the line in its place before it counts as there. */
const STABLE_FRAMES = 3;
/** How long the box rests before its place is saved. */
const SAVE_MS = 150;

/** A line to keep at an offset, once the text it is a line of is drawn. */
interface Target extends Omit<Place, "left"> {
  /** Left out, the box stays where it is sideways. */
  left?: number | undefined;
  text: string;
  until?: number;
}

function lineCount(text: string): number {
  let n = text.endsWith("\n") ? 0 : 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) n++;
  return Math.max(n, 1);
}

/**
 * Keeps a reader's place in one file: the line at the top of the box stays there when the box
 * gets wider or narrower, lines start or stop wrapping, or the text changes. A saved place and
 * a line to reveal go the same way. The rows near a line exist only once the box is near it,
 * so it takes a few frames; a wheel, a key or a press ends it.
 */
export class PlaceKeeper {
  #root: HTMLElement | null = null;
  #file: VirtualizedFile | null = null;
  #text: string | undefined;
  #place: Place = { line: 1, offset: 0, left: 0 };
  /** The box's scrollTop when the place was noted, or last set for the target. */
  #at = 0;
  #seen: string | number | undefined;
  #target: Target | null = null;
  #stable = 0;
  #frame = 0;
  #noting = 0;
  #saving: ReturnType<typeof setTimeout> | undefined;
  readonly #save: (place: SavedPlace) => void;
  #top: ((line: number) => void) | undefined;

  constructor(save: (place: SavedPlace) => void) {
    this.#save = save;
  }

  /** The text whose rows were drawn last. */
  get text(): string | undefined {
    return this.#text;
  }

  /** The line at the top of the box, counted from 1. */
  get top(): number {
    return this.#now().line;
  }

  /** Tells the line at the top each time the place is saved; returns how to stop. */
  onTop(tell: (line: number) => void): () => void {
    this.#top = tell;
    return () => { this.#top = undefined; };
  }

  /** The library's onPostRender: after each time it drew rows. */
  readonly drawn = (file: LibraryFile): void => {
    const shown = (file as VirtualizedFile)["getRenderedFile"]();
    if (!shown) return;
    this.#file = file as VirtualizedFile;
    const before = this.#text;
    this.#text = shown.contents;
    if (before !== undefined && before !== shown.contents && this.#target?.text !== shown.contents) {
      const { line, offset, left } = this.#now();
      this.#hold({ line: movedLine(before, shown.contents, line), offset, left, text: shown.contents });
    }
    // After the library is done with this pass (it scrolls too, to keep the line with the same
    // number in place), and before the frame is painted.
    if (this.#target) queueMicrotask(this.#step);
  };

  /** Starts on a box; returns how to stop. */
  attach(root: HTMLElement): () => void {
    this.#root = root;
    let width = root.clientWidth;
    const size = new ResizeObserver(() => {
      if (root.clientWidth === width) return;
      width = root.clientWidth;
      this.keep();
    });
    size.observe(root);
    const scrolled = () => { this.#scrolled(); };
    const taken = () => { this.#target = null; };
    root.addEventListener("scroll", scrolled, { passive: true });
    // Sideways it is a box inside the shadow root that scrolls.
    const shadow = this.#shadow();
    shadow?.addEventListener("scroll", scrolled, { passive: true, capture: true });
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) root.addEventListener(type, taken, { passive: true });
    return () => {
      size.disconnect();
      root.removeEventListener("scroll", scrolled);
      shadow?.removeEventListener("scroll", scrolled, { capture: true });
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) root.removeEventListener(type, taken);
      cancelAnimationFrame(this.#frame);
      cancelAnimationFrame(this.#noting);
      this.#frame = this.#noting = 0;
      if (this.#saving !== undefined) this.#flush();
      this.#root = null;
    };
  }

  /** Goes back to a saved place in `text`. */
  restore({ reveal, ...place }: SavedPlace, text: string): void {
    this.#seen = reveal;
    this.#place = place;
    this.#hold({ ...place, text });
  }

  /** Brings a line of `text` into view, for a `reveal` not followed yet. */
  reveal(line: number, reveal: string | number, text: string): void {
    if (reveal === this.#seen) return;
    this.#seen = reveal;
    const height = this.#root?.clientHeight ?? 0;
    this.#hold({ line: Math.min(Math.max(1, line), lineCount(text)), offset: Math.round(height * LINE_AT), left: 0, text });
  }

  /** Brings a line of `text` into view, as `reveal` does, for a match of the app's find in it. */
  goTo(line: number, text: string): void {
    this.#hold({ line, offset: Math.round((this.#root?.clientHeight ?? 0) * LINE_AT), text });
  }

  /** What a line is drawn in; null while it is not. */
  row(line: number): HTMLElement | null {
    return this.#shadow()?.querySelector<HTMLElement>(`[data-content] [data-line="${String(line)}"]`) ?? null;
  }

  /** The rows are about to be laid out another way. */
  keep(): void {
    if (this.#text === undefined) return;
    this.#hold(this.#target ?? { ...this.#place, text: this.#text });
  }

  /** The place the reader is at, also when the box was scrolled on since it was noted, a frame ago at most. */
  #now(): Place {
    const root = this.#root;
    const place = { ...this.#place, ...this.#target, left: this.#target?.left ?? this.#place.left };
    // At its end the box may have been moved by a text that got shorter.
    if (!root || root.scrollTop >= root.scrollHeight - root.clientHeight - 1) return place;
    return { ...place, offset: place.offset - (root.scrollTop - this.#at) };
  }

  #hold({ line, offset, left, text }: Target): void {
    this.#target = { line, offset, left, text };
    this.#at = NaN;
    this.#stable = 0;
    cancelAnimationFrame(this.#noting);
    this.#noting = 0;
    if (text === this.#text) this.#step();
  }

  #shadow(): ShadowRoot | null {
    return this.#root?.querySelector(DIFFS_TAG_NAME)?.shadowRoot ?? null;
  }

  readonly #step = (): void => {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
    const root = this.#root;
    const target = this.#target;
    // The text it is in is not drawn yet: `drawn` comes back here.
    if (!root || !target || target.text !== this.#text) return;
    target.until ??= performance.now() + HOLD_MS;
    const shadow = this.#shadow();
    const row = this.row(target.line);
    const from = root.scrollTop;
    if (row) {
      const offset = row.getBoundingClientRect().top - root.getBoundingClientRect().top;
      // The reader scrolls meanwhile, as with the scrollbar: follow. The library scrolls too,
      // but to keep the rows where they are on screen.
      if (Math.abs(from - this.#at) >= 1 && Math.abs(offset + from - this.#at - target.offset) < 1) target.offset = offset;
      root.scrollTop += offset - target.offset;
    }
    else root.scrollTop = (this.#file?.getLinePosition(target.line)?.top ?? 0) - target.offset;
    this.#at = root.scrollTop;
    const code = shadow?.querySelector("[data-code]");
    if (code && target.left !== undefined) code.scrollLeft = target.left;
    this.#stable = row && Math.abs(root.scrollTop - from) < 1 ? this.#stable + 1 : 0;
    if (this.#stable < STABLE_FRAMES && performance.now() < target.until) {
      this.#frame = requestAnimationFrame(this.#step);
      return;
    }
    this.#target = null;
    this.#note();
  };

  #scrolled(): void {
    if (this.#target || this.#noting) return;
    this.#noting = requestAnimationFrame(this.#note);
  }

  readonly #note = (): void => {
    this.#noting = 0;
    const root = this.#root;
    const shadow = this.#shadow();
    if (!root || !shadow) return;
    const { top, bottom } = root.getBoundingClientRect();
    const rows: LineRow[] = [];
    // Rows come in line order: read rects only down to the first that shows.
    for (const el of shadow.querySelectorAll<HTMLElement>("[data-content] [data-line]")) {
      const rect = el.getBoundingClientRect();
      rows.push({ line: Number(el.dataset.line), top: rect.top, height: rect.height });
      if (rect.height > 0 && rect.bottom > top + 1) break;
    }
    const first = topLineOf(rows, top, bottom);
    if (!first) return;
    this.#at = root.scrollTop;
    this.#place = { ...first, left: shadow.querySelector("[data-code]")?.scrollLeft ?? 0 };
    clearTimeout(this.#saving);
    this.#saving = setTimeout(() => { this.#flush(); }, SAVE_MS);
  };

  #flush(): void {
    clearTimeout(this.#saving);
    this.#saving = undefined;
    this.#top?.(this.#place.line);
    this.#save({ ...this.#place, ...(this.#seen !== undefined && { reveal: this.#seen }) });
  }
}
