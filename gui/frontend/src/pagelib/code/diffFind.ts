import type { FileDiffMetadata } from "@pierre/diffs";
import type { LineSide } from "../Diff";
import type { DiffEntry } from "./diffModels";
import { rowsOf } from "./diffRows";
import { sideOfRow } from "./textSelection";

/** A row of a diff: a line of a file, or with line 0 the file's own row. */
export interface FoundAt {
  id: string;
  side: LineSide;
  line: number;
}

interface Rows { texts: string[]; places: Omit<FoundAt, "id">[] }

/** What `Diff` gives the app's find: each file's row and its lines, in the order of one column. */
export class DiffFind {
  readonly #rows = new WeakMap<FileDiffMetadata, Rows>();
  #places: FoundAt[] = [];

  /** `left` says which files' lines are left out. A file that was not read has none yet. */
  texts(entries: readonly DiffEntry[], header: boolean, left: (entry: DiffEntry) => boolean): string[] {
    const texts: string[] = [];
    this.#places = [];
    for (const entry of entries) {
      const { id, file, drawn } = entry;
      if (header) {
        texts.push(file.oldPath ? `${file.oldPath} → ${file.path}` : file.path);
        this.#places.push({ id, side: "head", line: 0 });
      }
      if (!drawn || drawn.rows === 0 || file.binary || left(entry)) continue;
      const rows = this.#rowsOf(drawn.diff);
      for (const [i, text] of rows.texts.entries()) {
        const place = rows.places[i];
        if (!place) continue;
        texts.push(text);
        this.#places.push({ id, ...place });
      }
    }
    return texts;
  }

  at(index: number): FoundAt | undefined {
    return this.#places[index];
  }

  /** `boxOf` is the element of a file that is drawn. */
  element(index: number, boxOf: (id: string) => HTMLElement | undefined): Element | null {
    const at = this.#places[index];
    if (!at) return null;
    const box = boxOf(at.id);
    if (!box?.isConnected) return null;
    if (at.line === 0) return box.querySelector("[data-diff-file]");
    for (const row of box.shadowRoot?.querySelectorAll<HTMLElement>(`[data-content] [data-line="${String(at.line)}"]`) ?? []) {
      if ((sideOfRow(row) === "deletions") === (at.side === "base")) return row;
    }
    return null;
  }

  #rowsOf(diff: FileDiffMetadata): Rows {
    let rows = this.#rows.get(diff);
    if (!rows) {
      rows = { texts: [], places: [] };
      for (const { base, head, text } of rowsOf(diff)) {
        rows.texts.push(text.replace(/\r?\n$/, ""));
        rows.places.push(head === undefined ? { side: "base", line: base ?? 0 } : { side: "head", line: head });
      }
      this.#rows.set(diff, rows);
    }
    return rows;
  }
}
