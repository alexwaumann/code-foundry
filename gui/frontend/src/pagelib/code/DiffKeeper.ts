import type { CodeView, FileDiffMetadata } from "@pierre/diffs";
import { hiddenAt } from "./diffRows";
import type { DiffEntry } from "./diffModels";
import type { DiffPlace } from "./diffPlace";
import { movedLine } from "./place";

/** Where a revealed line lands: a third down, as in the app. */
const LINE_AT = 1 / 3;
/** How long the box rests before its place is kept. */
const SAVE_MS = 150;
/** Lines that are shown around one that was left out. */
const AROUND = 10;

type Anchor = { type: "item"; id: string; viewportOffset: number } | { type: "line"; id: string; lineNumber: number; side: "additions" | "deletions"; viewportOffset: number };
/** Of the library's view what its types leave out: the first line in view, by its own measures, and the height of the row that stays at the top. */
interface Inside {
  getScrollTop: () => number;
  getScrollAnchor: (scrollTop: number) => Anchor | undefined;
  getStickyHeaderOffset: () => number;
  idToItem: Map<string, { instance: { expandHunk: (hunk: number, direction: "up" | "down", lines: number) => void; hunksRenderer: { getExpandedHunk: (hunk: number) => { fromStart: number; fromEnd: number } } } }>;
}
/** Its inserts are known by a key. */
type View = CodeView<string>;
const inside = (view: View) => view as unknown as Inside;
const theirs = (side: DiffPlace["side"]) => (side === "base" ? "deletions" : "additions");

interface Target extends DiffPlace {
  /** Lines left out around it are brought in first, or are being read. */
  hidden?: "show" | "wait";
  /** Its offset is a third of the box, which is measured when it goes there: a page that opens at a line has no box yet. */
  third?: boolean;
}

/**
 * Keeps a reader's place in a diff. The library holds the first line in view while files come,
 * fold or wrap another way. This goes back to a saved place, or to a line to reveal, once the
 * file it is in has been read, finds a line again whose number changed, and tells each place
 * the box comes to rest at. A wheel, a key or a press ends what it is on its way to.
 */
export class DiffKeeper {
  #view: View | null = null;
  #root: HTMLElement | null = null;
  #entries: readonly DiffEntry[] = [];
  #target: Target | null = null;
  #saving: ReturnType<typeof setTimeout> | undefined;
  #tell: (place: DiffPlace) => void = () => undefined;

  onPlace(tell: (place: DiffPlace) => void): void {
    this.#tell = tell;
  }

  attach(view: View, root: HTMLElement): () => void {
    this.#view = view;
    this.#root = root;
    const scrolled = () => {
      clearTimeout(this.#saving);
      this.#saving = setTimeout(() => { this.flush(); }, SAVE_MS);
    };
    const taken = () => { this.#target = null; };
    root.addEventListener("scroll", scrolled, { passive: true });
    for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) root.addEventListener(type, taken, { passive: true });
    this.#follow();
    return () => {
      root.removeEventListener("scroll", scrolled);
      for (const type of ["wheel", "touchstart", "pointerdown", "keydown"]) root.removeEventListener(type, taken);
      if (this.#saving !== undefined) this.flush();
      this.#view = this.#root = null;
    };
  }

  /** The box's own place now; none before anything is drawn. */
  #here(): DiffPlace | null {
    const view = this.#view;
    const first = this.#entries[0];
    if (!view || !first) return null;
    const { getScrollTop, getScrollAnchor } = inside(view);
    const anchor = getScrollAnchor.call(view, getScrollTop.call(view));
    if (!anchor) return { path: first.id, side: "head", line: 0, offset: 0, left: 0 };
    const left = view.getRenderedItems().find((item) => item.id === anchor.id)?.element.shadowRoot?.querySelector("[data-code]")?.scrollLeft ?? 0;
    if (anchor.type === "item") return { path: anchor.id, side: "head", line: 0, offset: anchor.viewportOffset, left };
    return { path: anchor.id, side: anchor.side === "deletions" ? "base" : "head", line: anchor.lineNumber, offset: anchor.viewportOffset, left };
  }

  /** Tells the place now, if it is not on its way to another. */
  readonly flush = (): void => {
    clearTimeout(this.#saving);
    this.#saving = undefined;
    const place = this.#target ? null : this.#here();
    if (place) this.#tell(place);
  };

  /** Goes back to a place that was kept. */
  restore(place: DiffPlace): void {
    this.#target = place;
    this.#follow();
  }

  /** Brings a line into view, or with line 0 a file's row to the top. */
  reveal(path: string, side: DiffPlace["side"], line: number): void {
    this.#target = { path, side, line, offset: 0, left: 0, hidden: "show", third: line > 0 };
    this.#follow();
  }

  /** Other entries are about to be drawn. Returns what is to be done once the library has them, and before the frame is painted. */
  next(entries: readonly DiffEntry[]): () => void {
    const before = this.#entries;
    const place = before.length > 0 && !this.#target ? this.#here() : null;
    this.#entries = entries;
    return () => {
      if (this.#target) {
        this.#follow();
        return;
      }
      if (!place?.line) return;
      const was = before.find((entry) => entry.id === place.path)?.drawn?.of[place.side];
      const now = entries.find((entry) => entry.id === place.path)?.drawn?.of[place.side];
      if (typeof was !== "string" || typeof now !== "string" || was === now) return;
      const line = movedLine(was, now, place.line);
      // The library holds a line by its number.
      if (line !== place.line) this.#go({ ...place, line });
    };
  }

  #follow(): void {
    const target = this.#target;
    const entry = this.#entries.find(({ id }) => id === target?.path);
    if (!target || !entry || !this.#view || target.hidden === "wait") return;
    const { drawn, file } = entry;
    const item = this.#view.getItem(entry.id);
    // Its row until the file has been read, which brings it into view and so has it read.
    const done = target.line === 0 || (item?.collapsed ? drawn !== null || (!file.load && !!file.error) : drawn !== null);
    if (done && target.line > 0 && !item?.collapsed && drawn) {
      if (target.hidden && this.#bringIn(entry, drawn.diff, target)) {
        this.#target = { ...target, hidden: "wait" };
        return;
      }
      this.#target = null;
      const { third, hidden: _, ...place } = target;
      this.#go(third ? { ...place, offset: Math.round((this.#root?.clientHeight ?? 0) * LINE_AT) } : place);
      return;
    }
    if (done) this.#target = null;
    this.#go({ ...target, line: 0, offset: target.line ? 0 : target.offset });
  }

  /** Shows the lines that were left out around a line. True when they have to be read first. */
  #bringIn({ id, file: { expand } }: DiffEntry, diff: FileDiffMetadata, { side, line }: Target): boolean {
    const hidden = hiddenAt(diff, side, line);
    const view = this.#view;
    const instance = view && inside(view).idToItem.get(id)?.instance;
    if (!hidden || !instance) return false;
    const { hunk, fromStart, fromEnd } = hidden;
    const open = instance.hunksRenderer.getExpandedHunk(hunk);
    if (!diff.isPartial && (open.fromStart >= fromStart || open.fromEnd >= fromEnd)) return false;
    if (diff.isPartial && !expand) return false;
    const down = fromEnd < fromStart;
    instance.expandHunk(hunk, down ? "down" : "up", (down ? fromEnd - open.fromEnd : fromStart - open.fromStart) + AROUND);
    return diff.isPartial;
  }

  /** The rest of the file that the target is in was read, or is not to be had. */
  readonly wholeRead = (): void => {
    if (this.#target?.hidden !== "wait") return;
    const { hidden: _, ...target } = this.#target;
    this.#target = target;
    this.#follow();
  };

  #go({ path: id, side, line, offset, left }: DiffPlace): void {
    const view = this.#view;
    if (!view) return;
    if (line === 0) view.scrollTo({ type: "item", id, align: "start", offset, behavior: "instant" });
    else view.scrollTo({ type: "line", id, lineNumber: line, side: theirs(side), align: "start", offset: offset - inside(view).getStickyHeaderOffset.call(view), behavior: "instant" });
    view.render(true);
    const code = left > 0 && view.getRenderedItems().find((item) => item.id === id)?.element.shadowRoot?.querySelector("[data-code]");
    if (code) code.scrollLeft = left;
  }
}
