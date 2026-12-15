// @vitest-environment node
import type { ConnectError } from "@connectrpc/connect";
import { expect, it } from "vitest";
import { PageReadFailureSchema } from "../src/gen/codefoundry/v1/plugin_pb";
import { MockFiles } from "./files";
import { HOME } from "./filesystem";
import { fileRead, fileStat } from "./pageFiles";

const code = (read: () => unknown) => {
  try { return read(); } catch (err) { return (err as ConnectError).findDetails(PageReadFailureSchema)[0]?.code; }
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
    for (let offset: number | undefined = 0, revision: string | undefined; offset !== undefined;) {
      const part = fileRead(disk, { path, offset, length, ...(revision ? { revision } : {}) });
      expect(JSON.stringify(part).length).toBeLessThan(2 << 20);
      got.push(part.text === undefined ? Buffer.from(part.contents ?? "", "base64") : Buffer.from(part.text));
      ({ next: offset, revision } = part);
    }
    expect(Buffer.concat(got).equals(bytes)).toBe(true);
    expect(code(() => fileRead(disk, { path, revision: "another" }))).toBe("changed");
  }
});

it("says what is at a path, and refuses what no page reads", () => {
  const disk = files();
  const path = `${HOME}/notes/shot.png`;
  expect(fileStat(disk, { path })).toEqual({ path, exists: false, isDir: false, size: 0, outsideHome: false, editable: false });
  write(disk, path, new Uint8Array([1, 2]));
  expect(fileStat(disk, { base: "~/notes", path: "shot.png" })).toMatchObject({ path, exists: true, size: 2, mime: "image/png", media: "image" });
  expect(fileStat(disk, { path: "~/notes" })).toMatchObject({ exists: true, isDir: true });
  expect(() => fileRead(disk, { path: "~/notes" })).toThrow("is a folder");
  expect(code(() => fileRead(disk, { path: "~/notes/none" }))).toBe("not-found");
  for (const secret of ["~/.ssh/id", "~/.code-foundry/daemon.token"]) expect(() => fileStat(disk, { path: secret })).toThrow("pages may not read");
  expect(() => fileStat(disk, { path: "shot.png" })).toThrow("needs an absolute");
});
