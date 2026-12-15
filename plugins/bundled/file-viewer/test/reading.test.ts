import { expect, test } from "bun:test";
import type { FilePart } from "@cf/view";
import { readEnd, readStart, type ReadPart } from "../src/reading";

const signal = new AbortController().signal;

/** A disk with one file, read in parts of `size` bytes as "file.read" gives them. */
function disk(first: string | Uint8Array, size = 8) {
  let bytes = new Uint8Array();
  let revision = 0;
  const asked: Parameters<ReadPart>[0][] = [];
  const write = (next: string | Uint8Array) => { bytes = typeof next === "string" ? new TextEncoder().encode(next) : new Uint8Array(next); revision++; };
  write(first);
  const file = { write, asked, onRead: () => {}, read: (async (args) => {
    asked.push(args);
    if (args.revision && args.revision !== String(revision)) return { ok: false, error: "The file changed.", code: "changed" };
    let offset = args.offset ?? 0;
    if (args.tail) {
      offset = Math.max(0, bytes.length - args.length!);
      while (offset > 0 && bytes[offset - 1] !== 10) offset++;
    }
    let end = Math.min(bytes.length, offset + (args.tail ? bytes.length : size));
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    const part = bytes.slice(offset, end);
    const data: Partial<FilePart> = { revision: String(revision), size: bytes.length, offset, binary: bytes.includes(0), ...(end < bytes.length && { next: end }) };
    try { if (data.binary) throw 0; data.text = new TextDecoder("utf-8", { fatal: true }).decode(part); } catch { data.contents = btoa(String.fromCharCode(...part)); }
    file.onRead();
    return { ok: true, asked: false, exitCode: 0, message: "", data: data as FilePart };
  }) as ReadPart };
  return file;
}

test("a file is the sum of its parts, also where a character falls on the edge of one", async () => {
  const text = "één, zwei, trois\n".repeat(20);
  const size = new TextEncoder().encode(text).length;
  expect(await readStart(disk(text).read, "/a", 1e9, 0, signal)).toEqual({ text, start: 0, end: size, size, binary: false });
  expect(await readStart(disk("").read, "/a", 1e9, 0, signal)).toMatchObject({ text: "", end: 0, size: 0 });
});

test("a large file stops at the limit, or at the line it was opened at", async () => {
  const file = disk("1234567\n".repeat(100));
  expect(await readStart(file.read, "/a", 16, 0, signal)).toMatchObject({ text: "1234567\n".repeat(2), end: 16, size: 800 });
  expect((await readStart(file.read, "/a", 16, 50, signal)).text.split("\n").length).toBeGreaterThanOrEqual(50);
});

test("a file that changes during the read is read again from its start", async () => {
  const file = disk("a".repeat(40));
  file.onRead = () => { file.onRead = () => {}; file.write("b".repeat(40)); };
  expect((await readStart(file.read, "/a", 1e9, 0, signal)).text).toBe("b".repeat(40));
  file.onRead = () => file.write("c".repeat(40));
  expect(readStart(file.read, "/a", 1e9, 0, signal)).rejects.toThrow("The file changed.");
});

test("a binary file has no text, and bytes that are no UTF-8 are marked", async () => {
  expect(await readStart(disk(Uint8Array.of(1, 0, 2)).read, "/a", 1e9, 0, signal)).toMatchObject({ binary: true, text: "", size: 3 });
  expect((await readStart(disk(Uint8Array.of(65, 255, 66)).read, "/a", 1e9, 0, signal)).text).toBe("A�B");
});

test("a log that grows is read from its old end", async () => {
  const file = disk("one\ntwo\n", 1000);
  const before = await readEnd(file.read, "/a", 100, null, signal);
  file.write("one\ntwo\nthrée\n");
  const after = await readEnd(file.read, "/a", 100, before, signal);
  expect(after).toMatchObject({ text: "one\ntwo\nthrée\n", start: 0, end: 15, size: 15 });
  expect(file.asked.filter((a) => a.tail)).toHaveLength(1);
});

test("a log that was written anew, longer or shorter, is read as another file", async () => {
  for (const next of ["something else that is longer\n", "x\n", ""]) {
    const file = disk("one\ntwo\n", 1000);
    const before = await readEnd(file.read, "/a", 100, null, signal);
    file.write(next);
    expect((await readEnd(file.read, "/a", 100, before, signal)).text).toBe(next);
  }
});

test("a log followed for long keeps its last lines only", async () => {
  const file = disk("", 1e6);
  let all = "";
  let now = await readEnd(file.read, "/a", 100, null, signal);
  for (let i = 0; i < 100; i++) {
    file.write(all += `line ${i}\n`);
    now = await readEnd(file.read, "/a", 100, now, signal);
    expect(now.text.length).toBeLessThanOrEqual(200);
    expect(all.slice(now.start)).toBe(now.text);
  }
});
