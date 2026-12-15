/**
 * Reads a file part by part ("file.read"): from its start up to a limit, or its end as it
 * grows. No React and no page: `ask` does each read, and throws a Failure for one that fails.
 */
import { bytes } from "./client";
import type { FilePart, FileTarget, PageErrorCode, ReadTypes } from "./operations";

export type AskPart = (args: ReadTypes["file.read"][0]) => Promise<FilePart>;

export class Failure extends Error {
  readonly code: PageErrorCode | undefined;
  constructor(message: string, code?: PageErrorCode) {
    super(message);
    this.code = code;
  }
}

/** A part of a file, as text or as bytes. */
export interface Held<V> {
  value: V;
  /** Where it begins and ends in the file, in bytes. */
  start: number;
  end: number;
  /** The whole file's. */
  size: number;
  binary: boolean;
  revision: string;
  /** Where a later read can go on, if it can. */
  mark?: string;
}

/** What parts are put together as. A `joiner` is for the parts of one read, in order. */
export interface Form<V> {
  empty: V;
  joiner: () => { add: (part: FilePart) => void; value: () => V };
  join: (a: V, b: V) => V;
  /** The last `share` of a value, about, and how many bytes were before it. */
  last: (value: V, share: number) => [V, dropped: number];
  /** Stop at a file that is not text. */
  textOnly: boolean;
}

const sizeOf = (text: string) => new TextEncoder().encode(text).length;

export const asText: Form<string> = {
  empty: "",
  textOnly: true,
  joiner() {
    // A part that is not valid UTF-8 comes as bytes, and may end inside a character.
    const decoder = new TextDecoder();
    let text = "";
    return {
      add(part) { text += part.text === undefined ? decoder.decode(bytes(part.contents ?? ""), { stream: true }) : decoder.decode() + part.text; },
      value: () => text += decoder.decode(),
    };
  },
  join: (a, b) => a + b,
  // Whole lines, if there are any.
  last(text, share) {
    const from = Math.floor(text.length * (1 - share));
    const line = text.indexOf("\n", from) + 1;
    const at = line && line < text.length ? line : /[\uDC00-\uDFFF]/.test(text.charAt(from)) ? from + 1 : from;
    return [text.slice(at), sizeOf(text.slice(0, at))];
  },
};

function concat(parts: readonly Uint8Array<ArrayBuffer>[]): Uint8Array<ArrayBuffer> {
  const all = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
  let at = 0;
  for (const part of parts) { all.set(part, at); at += part.length; }
  return all;
}

export const asBytes: Form<Uint8Array<ArrayBuffer>> = {
  empty: new Uint8Array(),
  textOnly: false,
  joiner() {
    const parts: Uint8Array<ArrayBuffer>[] = [];
    return {
      add(part) { parts.push(part.text === undefined ? bytes(part.contents ?? "") : new TextEncoder().encode(part.text)); },
      value: () => concat(parts),
    };
  },
  join: (a, b) => concat([a, b]),
  last(value, share) {
    const at = Math.floor(value.length * (1 - share));
    return [value.slice(at), at];
  },
};

/** The most that one read brings. */
export const PART = 1024 * 1024;
/** How often to start over for a file that changes while it is read. */
const TRIES = 3;

const isChanged = (e: unknown) => e instanceof Failure && e.code === "changed";

export function linesIn(text: string): number {
  let lines = 1;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) lines++;
  return lines;
}

/** What to read from the start: this many bytes, and on until this line is there. */
export interface Wants { limit: number; line: number }

/**
 * The start of a file. `wants` is asked before each part, so it can rise meanwhile. With
 * `before`, what was read already, only the rest is read, if the file is still the same.
 */
export async function readStart<V>(ask: AskPart, target: FileTarget, form: Form<V>, wants: () => Wants, before?: Held<V>): Promise<Held<V>> {
  for (let tries = 1; ; tries++) {
    try {
      const joiner = form.joiner();
      let held = before;
      let next = held?.end ?? 0;
      let lines = typeof held?.value === "string" ? linesIn(held.value) : 1;
      for (;;) {
        const { limit, line } = wants();
        if (held && (next >= held.size || next >= limit && lines >= line)) break;
        // A file that something writes to all the time is read as it grows in the last try.
        const on = !held ? {} : tries < TRIES || !held.mark ? { offset: next, revision: held.revision } : { after: held.mark };
        const part = await ask({ ...target, ...on, length: next < limit ? Math.min(PART, limit - next) : PART });
        const { binary, revision, size, mark } = part;
        if (binary && form.textOnly) return { value: form.empty, start: 0, end: 0, size, binary, revision };
        joiner.add(part);
        if (line > lines) lines += linesIn(part.text ?? new TextDecoder().decode(bytes(part.contents ?? ""))) - 1;
        next = part.next ?? size;
        held = { value: form.empty, start: 0, end: next, size, binary, revision, mark };
      }
      return { ...held, value: before ? form.join(before.value, joiner.value()) : joiner.value() };
    } catch (e) {
      if (!isChanged(e) || tries === TRIES) throw e;
      before = undefined;
    }
  }
}

/**
 * The last `limit` bytes of a file, from the start of a line if it is text. With `before`, what
 * was read last, only what was written since, if the file still has the end of it.
 */
export async function readEnd<V>(ask: AskPart, target: FileTarget, form: Form<V>, limit: number, before?: Held<V>): Promise<Held<V>> {
  for (let tries = 1; ; tries++) {
    const kept = before?.mark !== undefined ? before : undefined;
    before = undefined;
    try {
      const joiner = form.joiner();
      let part = await ask({ ...target, ...(kept ? { after: kept.mark } : { tail: true, length: Math.min(limit, PART) }) });
      // More than would be kept was written meanwhile.
      if (kept && part.size - part.offset > limit) continue;
      const start = kept?.start ?? part.offset;
      for (;;) {
        if (part.binary && form.textOnly) return { value: form.empty, start: 0, end: 0, size: part.size, binary: true, revision: part.revision };
        joiner.add(part);
        if (part.next === undefined) break;
        part = await ask({ ...target, after: part.mark });
      }
      const { size, binary, revision, mark } = part;
      const added = joiner.value();
      const held: Held<V> = { value: kept ? form.join(kept.value, added) : added, start, end: size, size, binary, revision };
      // The end of a text may be half of a character, which the next read has to bring whole.
      if (!form.textOnly || part.text !== undefined) held.mark = mark;
      if (held.end - held.start <= 2 * limit) return held;
      const [value, dropped] = form.last(held.value, limit / (held.end - held.start));
      return { ...held, value, start: held.start + dropped };
    } catch (e) {
      if (!isChanged(e) || (tries >= TRIES && !kept)) throw e;
    }
  }
}
