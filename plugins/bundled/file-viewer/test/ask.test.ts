import { expect, test } from "bun:test";
import type { FileAsk } from "@cf/view";
import { askerOf, canTell, factsOf, plainLine, plainName, plainPath } from "../src/ask";

test("a thread's text is one plain paragraph: no controls, bidi or towers of marks", () => {
  expect(plainLine("  fix\n\tthe\u202Eport\u0007  ")).toBe("fix theport");
  expect(plainLine("e\u0301\u0301\u0301\u0301\u0301")).toBe("e\u0301\u0301\u0301");
  expect(plainName("a".repeat(60))).toBe(`${"a".repeat(48)}…`);
  expect(plainName("short")).toBe("short");
  const long = `/Users/dev/${"deep/".repeat(20)}config.toml`;
  const cut = plainPath(long);
  expect(Array.from(cut)).toHaveLength(72);
  expect(cut.startsWith("/Users/dev/deep/")).toBe(true);
  expect(cut.endsWith("/config.toml")).toBe(true);
});

test("who asked: the thread's name quoted, or a thread with none", () => {
  expect(askerOf("Fix stale PR badge")).toBe('Thread "Fix stale PR badge"');
  expect(askerOf("\u202E\u0007")).toBe("A thread");
  expect(askerOf("")).toBe("A thread");
});

test("a link says where a save really lands, the user's own home as ~", () => {
  const home = "/Users/dev";
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/dev/a.txt" }, home)).toEqual([]);
  expect(factsOf({ path: "/Users/dev/a.txt" }, home)).toEqual([]);
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/dev/notes/b.txt" }, home)).toEqual(["This path is a link: the file is really ~/notes/b.txt."]);
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/dev/b\u202Ec.txt" }, home)).toEqual(["This path is a link: the file is really ~/bc.txt (its name has characters not shown here)."]);
  // Another user's folder, or one whose name begins as the home's, is named whole.
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/other/b.txt" }, home)).toEqual(["This path is a link: the file is really /Users/other/b.txt."]);
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/develop/b.txt" }, home)).toEqual(["This path is a link: the file is really /Users/develop/b.txt."]);
  // A home that is not known is no ~ at all.
  expect(factsOf({ path: "/Users/dev/a.txt", realPath: "/Users/dev/b.txt" }, "")).toEqual(["This path is a link: the file is really /Users/dev/b.txt."]);
});

test("Save and tell answers with what was typed, or the user's save since the request", () => {
  const ask = { id: "r-1" } as FileAsk;
  const calm = { unsaved: false, busy: false, conflict: null, creating: false };
  expect(canTell({ ...calm, unsaved: true }, ask, "e1")).toBe(true);
  expect(canTell(calm, ask, "e1")).toBe(false);
  expect(canTell(calm, { ...ask, saved: "e1" }, "e1")).toBe(true);
  // The file changed after that save, or is still to be made: nothing answers it yet.
  expect(canTell(calm, { ...ask, saved: "e1" }, "e2")).toBe(false);
  expect(canTell({ ...calm, creating: true }, { ...ask, saved: "e1" }, "e1")).toBe(false);
  expect(canTell({ ...calm, unsaved: true, busy: true }, ask, "e1")).toBe(false);
  expect(canTell({ ...calm, unsaved: true, conflict: {} }, ask, "e1")).toBe(false);
});
