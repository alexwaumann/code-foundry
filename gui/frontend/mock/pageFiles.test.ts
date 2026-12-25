// @vitest-environment node
import type { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { PageCallFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { fileRead, fileStat } from "./pageFiles";

const code = (read: () => unknown) => {
  try { return read(); } catch (err) { return (err as ConnectError).findDetails(PageCallFailureSchema)[0]?.code; }
};
const files = () => new MockFiles(() => undefined);
const write = (disk: MockFiles, path: string, contents: Uint8Array) => { disk.writeFile({ path, baseDir: "", contents, modifiedAt: 0n, size: 0n, force: true, create: false }); };

it("cuts a file into parts that are its bytes, as the daemon does", () => {
  const disk = files();
  const path = `${HOME}/notes/parts.txt`;
  for (const [text, length] of [["aé€😀\n", 1], ["aé€😀\n", 3], ["\u0001".repeat(800_000), 0], ["caf\xe9 noir", 4]] as const) {
    const bytes = text.includes("noir") ? Uint8Array.from(text, (c) => c.charCodeAt(0)) : new TextEncoder().encode(text);
    write(disk, path, bytes);
    const got: Buffer[] = [];
    for (let offset: number | undefined = 0, etag: string | undefined; offset !== undefined;) {
      const part = fileRead(disk, { path, offset, length, ...(etag ? { etag } : {}) });
      expect(JSON.stringify(part).length).toBeLessThan(2 << 20);
      got.push(part.text === undefined ? Buffer.from(part.contents ?? "", "base64") : Buffer.from(part.text));
      ({ next: offset, etag } = part);
    }
    expect(Buffer.concat(got).equals(bytes)).toBe(true);
    expect(code(() => fileRead(disk, { path, etag: "another" }))).toBe("changed");
  }
});

it("says what is at a path, and refuses what no page reads", () => {
  const disk = files();
  const path = `${HOME}/notes/shot.png`;
  expect(fileStat(disk, { path })).toEqual({ path, exists: false, dir: false, size: 0, outsideHome: false, editable: false, viewable: false, unsaved: false });
  // Unsaved text of a file that is not there yet: that there is some, and nothing of it.
  disk.unsaved.edit(path, path, "SECRET=1", "");
  expect(fileStat(disk, { path })).toEqual({ path, exists: false, dir: false, size: 0, outsideHome: false, editable: false, viewable: false, unsaved: true });
  write(disk, path, new Uint8Array([1, 2]));
  expect(fileStat(disk, { base: "~/notes", path: "shot.png" })).toMatchObject({ path, exists: true, size: 2, mime: "image/png", media: "image", viewable: true });
  expect(fileStat(disk, { path: "~/notes" })).toMatchObject({ exists: true, dir: true });
  expect(() => fileRead(disk, { path: "~/notes" })).toThrow("is a folder");
  expect(code(() => fileRead(disk, { path: "~/notes/none" }))).toBe("not-found");
  for (const secret of ["~/.ssh/id", "~/.claude/.credentials.json", "~/.code-foundry/daemon.token"]) expect(() => fileStat(disk, { path: secret })).toThrow("may not be read");
  expect(() => fileStat(disk, { path: "shot.png" })).toThrow("needs an absolute");
});

it("reads on after a mark, and says when the file was written anew", () => {
  const disk = files();
  const path = `${HOME}/notes/app.log`;
  const put = (text: string) => { write(disk, path, new TextEncoder().encode(text)); };
  put("one\ntwo\n");
  const first = fileRead(disk, { path, length: 4 });
  const second = fileRead(disk, { path, after: first.mark });
  expect([first.text, second.offset, second.text]).toEqual(["one\n", 4, "two\n"]);
  put("one\ntwo\nthree\n");
  expect(fileRead(disk, { path, after: second.mark }).text).toBe("three\n");
  // The mark of a later part stands for the parts before it too.
  put("ONE\ntwo\nthree\n");
  expect(code(() => fileRead(disk, { path, after: second.mark }))).toBe("changed");
  put("one");
  expect(code(() => fileRead(disk, { path, after: first.mark }))).toBe("changed");
  expect(() => fileRead(disk, { path, after: "4" })).toThrow("not the mark of a part");
  expect(() => fileRead(disk, { path, after: first.mark, tail: true })).toThrow("takes no offset and no tail");
});

it("says whether the app's editor takes a file", () => {
  const disk = files();
  const editable = (name: string, text: string) => {
    write(disk, `${HOME}/notes/${name}`, new TextEncoder().encode(text));
    return fileStat(disk, { path: `${HOME}/notes/${name}` }).editable;
  };
  expect([editable("a.ts", "let a"), editable("a.svg", "<svg/>"), editable("a.bin", "\0")]).toEqual([true, false, false]);
  expect(fileStat(disk, { path: "~/notes" }).editable).toBe(false);
});
