/** The page operations file.stat and file.read over the mock's disk (internal/pageop file_*.go, internal/fsx slice.go). */
import { createHash } from "node:crypto";
import { ConnectError } from "@connectrpc/connect";
import type { FileInfo, FilePart } from "../src/pagelib/operations";
import type { MockGrant } from "./fileGrants";
import { etagOf, type MockFiles, type PageFile } from "./files";
import { resolveReadPath } from "./fsRules";
import { tailOf } from "./media";
import { pageReadFailed, pageReadRefused } from "./pageReadFailed";

const MAX_BYTES = 1 << 20;
/** plugin.MaxReadBytes, less the part's other fields. */
const MAX_JSON = (2 << 20) - (8 << 10);

const strict = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const textOf = (b: Uint8Array): string | undefined => {
  try { return strict.decode(b); } catch { return undefined; }
};

/** fsx.Reader.Resolve. */
export function resolve(args: Record<string, unknown>): string {
  const { path = "", base = "" } = args as { path?: string; base?: string };
  if ((base + path).includes("\0")) throw pageReadRefused("a path has no NUL");
  try {
    return resolveReadPath(base && resolveReadPath("", base), path);
  } catch (err) {
    throw pageReadRefused(ConnectError.from(err).rawMessage.replace(/^invalid argument: /, ""));
  }
}

/** fsx.RevisionOf of what a page's file operation found. */
const revisionOf = (f: PageFile): string => etagOf(f.data, f.modifiedAt);

/** fsx.ReadRoots.Probe: whether the file viewer can show the file at an absolute path. */
export function probe(files: MockFiles, path: string): "missing" | "viewable" | "blocked" {
  try {
    const f = files.readFile("", path, 1n);
    if (f.notFound) return "missing";
    const picture = f.mimeType === "application/pdf" || f.mimeType?.startsWith("image/");
    if (!f.isDir && (f.media || !f.binary || (picture && (f.size ?? 0n) <= 32n << 20n))) return "viewable";
  } catch {
    // Unreadable paths are never eligible for inference.
  }
  return "blocked";
}

export function fileStat(files: MockFiles, args: Record<string, unknown>, grant?: MockGrant): FileInfo {
  const f = files.pageFile(resolve(args), grant);
  // What the user typed in the app's editor and did not save: that there is some, and nothing of it.
  const unsaved = files.unsaved.has(files.realOf(f.path));
  if (!f.realPath) return { path: f.path, exists: false, dir: false, size: 0, outsideHome: f.outsideHome, editable: false, viewable: false, unsaved };
  const kind = f.mime?.split("/")[0] ?? "";
  const media = f.mime === "application/pdf" ? "pdf" : kind === "image" || kind === "audio" || kind === "video" ? kind : undefined;
  return {
    path: f.path, realPath: f.realPath, exists: true, dir: !!f.isDir, size: f.data?.length ?? 0,
    modifiedAt: new Date(f.modifiedAt ?? 0).toISOString(), etag: revisionOf(f), ...(f.mode === undefined ? {} : { mode: f.mode }),
    ...(f.mime ? { mime: f.mime } : {}), ...(media ? { media } : {}), outsideHome: f.outsideHome,
    editable: !f.isDir && takesEdit(files, f.path), viewable: probe(files, f.path) === "viewable", unsaved,
  };
}

/** pageop.Deps.CheckEdit: the app's editor takes the file. */
function takesEdit(files: MockFiles, path: string): boolean {
  try { return files.editable("", path) !== ""; } catch { return false; }
}

/** pageop.markOf: the mark for the bytes of data up to end, from from or the last MiB before end. */
export function markOf(data: Uint8Array, from: number, end: number): string {
  const at = Math.max(from, end - MAX_BYTES);
  return `${String(at)}.${String(end - at)}.${createHash("sha256").update(data.subarray(at, end)).digest("hex").slice(0, 32)}`;
}

/** pageop.parseMark and mark.bytes: the bytes the mark stands for, undefined if the file does not have them any more. */
function markIn(data: Uint8Array, mark: string): { from: number; end: number } | undefined {
  if (!mark) return { from: 0, end: 0 };
  const [, from, size] = /^(\d+)\.(\d+)\.\S+$/.exec(mark) ?? [];
  if (!size || Number(size) > MAX_BYTES) throw pageReadRefused("after is not the mark of a part");
  const end = Number(from) + Number(size);
  return end <= data.length && markOf(data, Number(from), end) === mark ? { from: Number(from), end } : undefined;
}

/** What the character c takes in a JSON string at most (fsx jsonBytes). */
function jsonBytes(c: string): number {
  if (/^[\n\t\r"\\]$/.test(c)) return 2;
  return c < " " || c === "\u2028" || c === "\u2029" || c === "\ufffd" ? 6 : Buffer.byteLength(c);
}

/** Whether b is the start of a character that goes on after it. */
function cutCharacter(b: Uint8Array): boolean {
  const lead = b[0] ?? 0;
  const bytes = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
  return b.length < bytes && b.subarray(1).every((c) => (c & 0xc0) === 0x80);
}

/** fsx.textEnd: the text from the start of b, cut between two characters, undefined if it is not valid UTF-8. */
function textPart(b: Uint8Array, length: number): { text: string; bytes: number } | undefined {
  let end = Math.min(length, b.length);
  const back = [1, 2, 3].find((n) => n <= end && cutCharacter(b.subarray(end - n, end))) ?? 0;
  if (back < end) end -= back;
  // One character that is longer than the length comes whole.
  else while (end < b.length && cutCharacter(b.subarray(0, end))) end++;
  const text = textOf(b.subarray(0, end));
  if (text === undefined) return undefined;
  let chars = 0;
  let cost = 2;
  for (const c of text) {
    cost += jsonBytes(c);
    if (chars && cost > MAX_JSON) break;
    chars += c.length;
  }
  return { text: text.slice(0, chars), bytes: Buffer.byteLength(text.slice(0, chars)) };
}

/** pageop.openFile: the file at the path, and no folder. */
export function openFile(files: MockFiles, args: Record<string, unknown>, grant?: MockGrant) {
  const f = files.pageFile(resolve(args), grant);
  if (!f.realPath) throw pageReadFailed(`there is no file at ${f.path}`, "not-found");
  if (!f.data) throw pageReadRefused(`${f.path} is a folder`);
  return { path: f.path, data: f.data, mime: f.mime ?? "", binary: !!f.binary, modifiedAt: f.modifiedAt, etag: revisionOf(f) };
}

export function fileRead(files: MockFiles, args: Record<string, unknown>, grant?: MockGrant): FilePart {
  const { offset = 0, length = 0, tail = false, etag = "", after = "" } = args as { offset?: number; length?: number; tail?: boolean; etag?: string; after?: string };
  if (offset < 0 || length < 0) throw pageReadRefused("offset and length are not negative");
  if (tail && offset) throw pageReadRefused("tail reads the end, so it takes no offset");
  if (after && (tail || offset)) throw pageReadRefused("after says where to begin, so it takes no offset and no tail");
  const f = openFile(files, args, grant);
  const now = f.etag;
  if (etag && etag !== now) throw pageReadFailed(`${f.path} has changed`, "changed");
  const size = f.data.length;
  const most = Math.min(length || MAX_BYTES, MAX_BYTES);
  const had = markIn(f.data, after);
  if (!had) throw pageReadFailed(`${f.path} was written anew`, "changed");
  let at = Math.min(offset + had.end, size);
  if (tail) at = f.binary ? Math.max(0, size - most) : tailOf(f.data, most).offset;
  const rest = f.data.subarray(at);
  const part = f.binary ? undefined : textPart(rest, most);
  const bytes = part?.bytes ?? Math.min(most, rest.length);
  return {
    etag: now, size, offset: at, ...(at + bytes < size ? { next: at + bytes } : {}), binary: f.binary,
    mark: markOf(f.data, after ? had.from : at, at + bytes), ...(f.mime ? { mime: f.mime } : {}),
    ...(part ? { text: part.text } : { contents: Buffer.from(rest.subarray(0, bytes)).toString("base64") }),
  };
}
