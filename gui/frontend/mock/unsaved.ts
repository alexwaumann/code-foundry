/**
 * The daemon's unsaved text (internal/store/unsaved): what the user typed in a File tab and has
 * not saved, in memory, one text per file by where its links lead. Each hand-in names the one
 * before it by its etag, so of two tabs the one that is behind is refused.
 */

/** unsaved.MaxText: what the File tab edits. */
export const MAX_TEXT = 1 << 20;
/** unsaved.MaxTotal. */
export const MAX_TOTAL = 64 << 20;

export interface UnsavedText {
  path: string;
  asked: string;
  text: string;
  etag: string;
  base: string;
}

/** Why a hand-in was not taken (unsaved.ErrBehind, ErrTooLarge, ErrFull). */
export type Refused = "behind" | "large" | "full";

const MARK = "~";
const encoder = new TextEncoder();
const bytes = (s: string) => encoder.encode(s).length;
/** The daemon's run, in every etag it gives: another after a restart. Web crypto, so that a component test can load the store too. */
const newRun = () => Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("");

export class MockUnsaved {
  private readonly texts = new Map<string, UnsavedText>();
  private total = 0;
  private seq = 0;
  private run = newRun();

  /** A new daemon: nothing held, and another run in the etags. */
  reset(): void {
    this.texts.clear();
    this.total = 0;
    this.seq = 0;
    this.run = newRun();
  }

  /** Store.Over: the base of a hand-in over `etag`, the etag of the file its text is typed over; "behind" when another text is held. */
  over(real: string, etag: string): { base: string } | "behind" {
    const held = this.texts.get(real);
    if (held && etag === held.etag) return { base: held.base };
    if (held) return "behind";
    return { base: etag.includes(MARK) ? etag.slice(0, etag.indexOf(MARK)) : etag };
  }

  /** Store.Unchanged: a hand-in of the text of the version it is typed over holds nothing, and the text `etag` names goes. */
  unchanged(real: string, etag: string): "behind" | undefined {
    const held = this.texts.get(real);
    if (!held) return undefined;
    if (etag !== held.etag) return "behind";
    this.drop(real, held);
    return undefined;
  }

  /** Store.Edit: typed over `etag`, the held text's, or with none held the file's (or a stale text's, whose base it carries). */
  edit(real: string, asked: string, text: string, etag: string): UnsavedText | Refused {
    if (bytes(text) > MAX_TEXT) return "large";
    const held = this.texts.get(real);
    const over = this.over(real, etag);
    if (over === "behind") return "behind";
    const { base } = over;
    const was = held ? bytes(held.text) : 0;
    if (this.total - was + bytes(text) > MAX_TOTAL) return "full";
    this.seq += 1;
    const t = { path: real, asked, text, base, etag: `${base}${MARK}${this.run}${this.seq.toString(36)}` };
    this.texts.set(real, t);
    this.total += bytes(text) - was;
    return t;
  }

  /** Store.Discard: whether there was text; "behind" when `etag` is not the held one's. */
  discard(real: string, etag: string): boolean | "behind" {
    const held = this.texts.get(real);
    if (!held) return false;
    if (etag && etag !== held.etag) return "behind";
    this.drop(real, held);
    return true;
  }

  /** Store.Saved: the text `etag` stands for is written; a newer one stays, over what was written. Whether one does. */
  saved(real: string, etag: string, written: string): boolean {
    const t = this.texts.get(real);
    if (!t) return false;
    if (t.etag !== etag) {
      t.base = written;
      return true;
    }
    this.drop(real, t);
    return false;
  }

  private drop(real: string, t: UnsavedText): void {
    this.texts.delete(real);
    this.total -= bytes(t.text);
  }

  get(real: string): UnsavedText | undefined {
    return this.texts.get(real);
  }

  has(real: string): boolean {
    return this.texts.has(real);
  }

  /** Store.List, by path. */
  list(): UnsavedText[] {
    return [...this.texts.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  }
}

/** AppDeps.unsavedRow: the row of a restart's or a stop's question for the unsaved text it loses, "Unsaved text in sidebar.tsx and todo.md"; "" for none. */
export function unsavedRow(files: readonly Pick<UnsavedText, "path">[]): string {
  if (files.length === 0) return "";
  const names = files.slice(0, 3).map((f) => f.path.slice(f.path.lastIndexOf("/") + 1));
  if (files.length > 3) names.push(`${String(files.length - 3)} more`);
  return `Unsaved text in ${andWords(names)}`;
}

/** The daemon's andWords: "a", "a and b", "a, b and c". Here rather than imported: the app's tests read this file, and it brings in nothing of the mock. */
function andWords(w: readonly string[]): string {
  return w.length < 2 ? w.join("") : `${w.slice(0, -1).join(", ")} and ${w[w.length - 1] ?? ""}`;
}

/** AppDeps.unsavedCard: what a card says of the unsaved text that ending the daemon loses, each file by its name; "" for none. */
export function unsavedCard(files: readonly Pick<UnsavedText, "path">[], unless: string, tildePath: (p: string) => string): string {
  const names = files.map((f) => tildePath(f.path));
  const tail = unless ? `, ${unless}` : "";
  if (names.length === 0) return "";
  if (names.length === 1) return `The unsaved text of ${names[0] ?? ""} is lost${tail}.`;
  return `The unsaved text of ${String(names.length)} files is lost${tail}: ${names.join(", ")}.`;
}
