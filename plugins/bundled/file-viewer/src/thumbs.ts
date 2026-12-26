/**
 * A gallery's thumbnails, as the app's own gallery makes them (gui/frontend/src/components/gallery
 * thumbStore.ts and thumbnail.ts): each image is read once for the grid and the filmstrip, at most
 * two at a time, and kept at most THUMB_EDGE px on a side, so that a grid of large screenshots does
 * not hold a full-size decode per tile. A tile that scrolls away before its turn is not read.
 */

/** What a tile shows for an image. */
export type Thumb = { state: "loading" } | { state: "ready"; url: string } | { state: "failed"; reason: string };

/** A failure to show the user as it is; anything else reads as FAILED_READ. */
export class ImageFailure extends Error {}

/** What a tile says when the read itself failed. */
export const FAILED_READ = "Cannot read";

/**
 * What a tile says of a file that pages may not read, such as a key (fsx.ErrRefused): a File tab
 * of it alone asks the user to show it to the view, or draws it with the app's own.
 */
export const REFUSED_HINT = "Open it by itself to show it";

/** Whether a read failed because pages may not read the file: fsx.ErrRefused, which comes as "invalid" with these words (TestRefusedWords keeps them). */
export function refused(code: string | undefined, error: string | undefined): boolean {
  return code === "invalid" && !!error?.includes("may not be read");
}

/** How many images are read and shrunk at once. Each can hold a whole file and its full decode. */
export const THUMB_SLOTS = 2;

/** The longest side of a thumbnail in px: a wide tile (about 320 px) at 2x. */
export const THUMB_EDGE = 640;

interface Entry {
  path: string;
  /** Tiles showing it now. */
  holders: number;
  thumb: Thumb;
  /** Set while it runs; what stops it when no tile wants it any more. */
  run: AbortController | null;
}

const LOADING: Thumb = { state: "loading" };

/**
 * One gallery's thumbnails, by path. A tile holds what it shows; only held images load, oldest
 * ask first, and one no tile holds any more stops. A thumbnail that is ready stays until `clear`:
 * it is small. `load` gives a URL for the image; `revoke` frees one.
 */
export class ThumbStore {
  private entries = new Map<string, Entry>();
  private queue: Entry[] = [];
  private running = 0;
  private listeners = new Map<string, Set<() => void>>();

  constructor(
    private readonly load: (path: string, signal: AbortSignal) => Promise<string>,
    private readonly revoke: (url: string) => void,
    private readonly slots = THUMB_SLOTS,
  ) {}

  /** What to show for the image at path (a stable object until it changes). */
  peek(path: string): Thumb {
    return this.entries.get(path)?.thumb ?? LOADING;
  }

  /** Calls `listener` when the thumb for path changes. */
  subscribe(path: string, listener: () => void): () => void {
    const set = this.listeners.get(path) ?? new Set();
    this.listeners.set(path, set);
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0 && this.listeners.get(path) === set) this.listeners.delete(path);
    };
  }

  /** A tile shows the image at path: it loads if it has to. Returns the release. */
  hold(path: string): () => void {
    let entry = this.entries.get(path);
    if (!entry) {
      entry = { path, holders: 0, thumb: LOADING, run: null };
      this.entries.set(path, entry);
      this.queue.push(entry);
    }
    const held = entry;
    held.holders += 1;
    this.pump();
    return () => {
      held.holders -= 1;
      if (held.holders === 0 && held.thumb.state === "loading") this.drop(held);
    };
  }

  /** Stops everything and frees every thumbnail. */
  clear(): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.thumb.state === "ready") this.revoke(entry.thumb.url);
      this.drop(entry);
    }
  }

  /** Forgets an entry: out of the queue, stopped if it runs, so a later hold starts over. */
  private drop(entry: Entry): void {
    if (this.entries.get(entry.path) === entry) this.entries.delete(entry.path);
    this.queue = this.queue.filter((e) => e !== entry);
    entry.run?.abort();
    this.notify(entry.path);
  }

  private pump(): void {
    while (this.running < this.slots) {
      const entry = this.queue.shift();
      if (!entry) return;
      this.running += 1;
      void this.start(entry).finally(() => {
        this.running -= 1;
        this.pump();
      });
    }
  }

  private async start(entry: Entry): Promise<void> {
    const run = new AbortController();
    entry.run = run;
    let thumb: Thumb;
    try {
      thumb = { state: "ready", url: await this.load(entry.path, run.signal) };
    } catch (err) {
      thumb = { state: "failed", reason: err instanceof ImageFailure ? err.message : FAILED_READ };
    }
    entry.run = null;
    if (this.entries.get(entry.path) !== entry) {
      if (thumb.state === "ready") this.revoke(thumb.url);
      return;
    }
    entry.thumb = thumb;
    this.notify(entry.path);
  }

  private notify(path: string): void {
    for (const listener of this.listeners.get(path) ?? []) listener();
  }
}

/** The size to draw a width by height image at, its longest side `edge`; null for one that is small enough already. */
export function thumbSize(width: number, height: number, edge: number): { width: number; height: number } | null {
  const scale = edge / Math.max(width, height);
  if (!(scale < 1)) return null;
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** What a thumbnail is encoded as: a JPEG stays one, and anything else may have transparency. */
export function thumbMime(mime: string): string {
  return mime === "image/jpeg" ? mime : "image/png";
}
