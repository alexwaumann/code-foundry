// @vitest-environment node
import { describe, expect, it } from "vitest";
import { splitPath } from "./path";

describe("splitPath", () => {
  it.each([
    ["a.ts", "", "a.ts"],
    ["a/b/c.ts", "a/b/", "c.ts"],
    ["emb/", "", "emb/"],
    ["a/emb/", "a/", "emb/"],
  ])("%s", (path, dir, name) => {
    expect(splitPath(path)).toEqual([dir, name]);
  });
});
