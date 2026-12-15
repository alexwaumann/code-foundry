import { beforeAll, describe, expect, it, vi } from "vitest";
import { fakeFile, type FakeFile } from "./testFile";

/** As a page has it before the module loads. */
let parts: typeof import("./fileParts");
beforeAll(async () => {
  vi.stubGlobal("cfView", {});
  parts = await import("./fileParts");
});

const at = { path: "/a" };
const ask = (file: FakeFile) => (args: Parameters<FakeFile["read"]>[0]) => {
  const { data, error = "", code } = file.read(args);
  return data ? Promise.resolve(data) : Promise.reject(new parts.Failure(error, code));
};
const start = (file: FakeFile, limit = 1e9, line = 0) => parts.readStart(ask(file), at, parts.asText, () => ({ limit, line }));
const end = (file: FakeFile, limit: number, before?: Awaited<ReturnType<typeof start>>) => parts.readEnd(ask(file), at, parts.asText, limit, before);
const sizeOf = (text: string) => new TextEncoder().encode(text).length;

describe("from the start of a file", () => {
  it("is the sum of its parts, also where a character falls on the edge of one", async () => {
    const text = "één, zwei, trois\n".repeat(20);
    expect(await start(fakeFile(text, 8))).toMatchObject({ value: text, start: 0, end: sizeOf(text), size: sizeOf(text), binary: false });
    expect(await start(fakeFile("", 8))).toMatchObject({ value: "", end: 0, size: 0 });
    const bytes = Uint8Array.from({ length: 100 }, (_, i) => i);
    expect((await parts.readStart(ask(fakeFile(bytes, 8)), at, parts.asBytes, () => ({ limit: 1e9, line: 0 }))).value).toEqual(bytes);
  });

  it("stops at the limit, or at the line it was opened at", async () => {
    const file = fakeFile("1234567\n".repeat(100), 8);
    expect(await start(file, 20)).toMatchObject({ value: "1234567\n1234567\n1234", end: 20, size: 800 });
    expect(parts.linesIn((await start(file, 16, 50)).value)).toBe(50);
  });

  it("goes on where it was, and starts over if the file is another one", async () => {
    const file = fakeFile("a".repeat(40), 8);
    const before = await start(file, 16);
    file.asked.length = 0;
    const more = () => parts.readStart(ask(file), at, parts.asText, () => ({ limit: 1e9, line: 0 }), before);
    expect((await more()).value).toBe("a".repeat(40));
    expect(file.asked[0]?.offset).toBe(16);
    file.write("b".repeat(40));
    expect((await more()).value).toBe("b".repeat(40));
  });

  it("starts over for a file that changes meanwhile, and in the end takes one that only grows", async () => {
    const file = fakeFile("a".repeat(40), 8);
    let saves = 0;
    file.onRead = () => { if (saves++ === 0) file.write("b".repeat(40)); };
    expect((await start(file)).value).toBe("b".repeat(40));
    file.onRead = () => { if (saves++ < 30) file.write("b".repeat(40 + saves)); };
    expect((await start(file)).value).toMatch(/^b{45,}$/);
    file.onRead = () => { file.write(String(saves++).repeat(20)); };
    await expect(start(file)).rejects.toThrow("changed");
  });

  it("has no text of a binary file, and marks bytes that are no UTF-8", async () => {
    expect(await start(fakeFile(Uint8Array.of(1, 0, 2)))).toMatchObject({ binary: true, value: "", size: 3 });
    expect((await start(fakeFile(Uint8Array.of(65, 255, 66)))).value).toBe("A�B");
    // Each part of such a file comes as bytes, and can end inside a character.
    expect((await start(fakeFile(Uint8Array.of(255, 195, 169, 66), 2))).value).toBe("�éB");
  });
});

describe("the end of a file", () => {
  it("is read on from where it was when the file grows", async () => {
    const file = fakeFile("one\ntwo\n");
    const before = await end(file, 100);
    file.write("one\ntwo\nthrée\n");
    expect(await end(file, 100, before)).toMatchObject({ value: "one\ntwo\nthrée\n", start: 0, end: 15, size: 15 });
    expect(file.asked.filter((a) => a.tail)).toHaveLength(1);
  });

  it("is read anew when the file was written anew, longer or shorter", async () => {
    for (const next of ["something else that is longer\n", "x\n", "", "1ne\ntwo\nthree\n"]) {
      const file = fakeFile("one\ntwo\n");
      const before = await end(file, 100);
      file.write(next);
      expect((await end(file, 100, before)).value).toBe(next);
    }
  });

  it("keeps its last lines only", async () => {
    const file = fakeFile("");
    let all = "";
    let now = await end(file, 100);
    for (let i = 0; i < 100; i++) {
      file.write(all += `liné ${String(i)}\n`);
      now = await end(file, 100, now);
      expect(now.end - now.start).toBeLessThanOrEqual(200);
      expect(now.value.startsWith("liné ")).toBe(true);
      expect(all.endsWith(now.value)).toBe(true);
      expect(now.start).toBe(sizeOf(all) - sizeOf(now.value));
    }
    // One long line has no better place to cut.
    file.write(all += "x".repeat(150));
    now = await end(file, 100, now);
    file.write(`${all}${"x".repeat(90)}`);
    now = await end(file, 100, now);
    expect(now.value).toMatch(/^x{90,200}$/);
  });

  it("skips to the end when much was written", async () => {
    const file = fakeFile("a\n");
    const before = await end(file, 100);
    file.write("a\n".repeat(1000));
    const now = await end(file, 100, before);
    expect(now).toMatchObject({ end: 2000 });
    expect(now.start).toBeGreaterThan(1800);
  });

  it("has a character whole that was written in two halves", async () => {
    const [first, second] = [Uint8Array.of(65, 195), Uint8Array.of(65, 195, 169)];
    const file = fakeFile(first);
    const before = await end(file, 100);
    expect(before.value).toBe("A�");
    file.write(second);
    expect((await end(file, 100, before)).value).toBe("Aé");
  });
});
