import type { FilePart, PageErrorCode, ReadTypes } from "./operations";

interface Answer { ok: boolean; data?: FilePart; error?: string; code?: PageErrorCode }

/** One file on a disk, which "file.read" gives in parts of `most` bytes, by the daemon's rules. */
export function fakeFile(first: string | Uint8Array, most = 1024 * 1024) {
  let bytes = new Uint8Array();
  let etag = 0;
  const text = new TextDecoder("utf-8", { fatal: true });
  const markOf = (start: number, end: number) => `${String(start)}.${btoa(String.fromCharCode(...bytes.slice(start, end)))}`;
  const changed: Answer = { ok: false, error: "The file has changed", code: "changed" };
  const file = {
    asked: [] as ReadTypes["file.read"][0][],
    /** Runs after each read. */
    onRead: () => {},
    etag: () => String(etag),
    size: () => bytes.length,
    /** Whether the app's editor takes it (internal/fsx/editable.go): text, whole in one read, all of it UTF-8. */
    editable: () => !bytes.includes(0) && bytes.length <= most && (() => { try { text.decode(bytes); return true; } catch { return false; } })(),
    write(next: string | Uint8Array) {
      bytes = new Uint8Array(typeof next === "string" ? new TextEncoder().encode(next) : next);
      etag++;
    },
    read(args: ReadTypes["file.read"][0]): Answer {
      file.asked.push(args);
      if (args.etag && args.etag !== String(etag)) return changed;
      const length = Math.min(args.length ?? most, most);
      let offset = args.offset ?? 0;
      let from: number | undefined;
      if (args.after !== undefined) {
        const [start = "", had = ""] = args.after.split(".");
        from = Number(start);
        offset = from + atob(had).length;
        if (markOf(from, offset) !== args.after) return changed;
      }
      if (args.tail && bytes.length > length) {
        offset = bytes.length - length;
        while (offset < bytes.length && bytes[offset - 1] !== 10) offset++;
      }
      let end = Math.min(bytes.length, offset + length);
      const valid = (to: number) => { try { text.decode(bytes.slice(offset, to)); return true; } catch { return false; } };
      if (!valid(end) && end < bytes.length) {
        const back = [1, 2, 3].find((n) => end - n > offset && valid(end - n));
        if (back) end -= back;
      }
      const binary = bytes.includes(0);
      const part = bytes.slice(offset, end);
      const data: FilePart = {
        etag: String(etag), size: bytes.length, offset, binary, mark: markOf(from ?? offset, end), ...(end < bytes.length && { next: end }),
        ...(binary || !valid(end) ? { contents: btoa(String.fromCharCode(...part)) } : { text: text.decode(part) }),
      };
      file.onRead();
      return { ok: true, data };
    },
  };
  file.write(first);
  return file;
}
export type FakeFile = ReturnType<typeof fakeFile>;
