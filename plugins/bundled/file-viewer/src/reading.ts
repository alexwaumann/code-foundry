import type { FilePart, HostResult, PageReads } from "@cf/view";

/** Reads a part of the file, with "file.read". Passed in, so that tests need no page. */
export type ReadPart = (args: PageReads["file.read"][0][0], signal: AbortSignal) => Promise<HostResult<FilePart>>;

export interface ReadText {
  text: string;
  /** Where the text begins and ends in the file, in bytes. */
  start: number;
  end: number;
  size: number;
  binary: boolean;
}

export const MIB = 1024 * 1024;
/** How often to start over for a file that changes during the read. After that its next change does it. */
const TRIES = 3;

const bytesOf = (base64: string) => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
/** A part that is not valid UTF-8 comes as bytes. What cannot be read of it becomes �. */
const textOf = (part: FilePart) => part.text ?? new TextDecoder().decode(bytesOf(part.contents ?? ""));

async function ask(read: ReadPart, args: Parameters<ReadPart>[0], signal: AbortSignal): Promise<FilePart> {
  const result = await read(args, signal);
  signal.throwIfAborted();
  if (!result.ok) throw Object.assign(new Error(result.error), { code: result.code });
  if (result.asked) throw new Error(result.message);
  return result.data;
}

/** The text from the start of a file, in parts: `limit` bytes of it, and on until it has `line`. */
export async function readStart(read: ReadPart, path: string, limit: number, line: number, signal: AbortSignal): Promise<ReadText> {
  for (let tries = 1; ; tries++) {
    try {
      let text = "";
      let lines = 1;
      let next: number | undefined = 0;
      let part: FilePart | undefined;
      while (next !== undefined && (next < limit || lines < line)) {
        part = await ask(read, { path, offset: next, ...(part && { revision: part.revision }) }, signal);
        if (part.binary) return { text: "", start: 0, end: 0, size: part.size, binary: true };
        const more = textOf(part);
        if (line > 1) lines += more.split("\n").length - 1;
        text += more;
        next = part.next;
      }
      const size = part?.size ?? 0;
      return { text, start: 0, end: next ?? size, size, binary: false };
    } catch (e) {
      if ((e as { code?: string }).code !== "changed" || tries === TRIES) throw e;
    }
  }
}

/** How much of the old end is read again, to see that the file grew and is no other one. */
const OVERLAP = 256;

/**
 * The last `limit` bytes, from the start of a line. Given what was read before, only what was
 * written since. A revision does not say whether a file grew or was written anew, so the end of
 * the old text has to be where it was.
 */
export async function readEnd(read: ReadPart, path: string, limit: number, before: ReadText | null, signal: AbortSignal): Promise<ReadText> {
  if (before && !before.binary && before.text) {
    const known = before.text.slice(-OVERLAP).replace(/^[\uDC00-\uDFFF]/, "");
    let next: number | undefined = before.end - new TextEncoder().encode(known).length;
    let text = "";
    let size = 0;
    while (next !== undefined && next >= 0) {
      const part: FilePart = await ask(read, { path, offset: next }, signal);
      text += textOf(part);
      size = part.size;
      if (part.binary || !text.startsWith(known)) break;
      next = part.next;
      if (next !== undefined) continue;
      return cutStart({ text: before.text + text.slice(known.length), start: before.start, end: size, size, binary: false }, limit);
    }
  }
  const part = await ask(read, { path, tail: true, length: limit }, signal);
  return { text: part.binary ? "" : textOf(part), start: part.offset, end: part.next ?? part.size, size: part.size, binary: part.binary };
}

/** Drops whole lines from the start of a text that has grown to twice the limit. */
function cutStart(read: ReadText, limit: number): ReadText {
  if (read.end - read.start <= 2 * limit) return read;
  const at = read.text.indexOf("\n", read.text.length - limit) + 1;
  return { ...read, text: read.text.slice(at), start: read.start + new TextEncoder().encode(read.text.slice(0, at)).length };
}
