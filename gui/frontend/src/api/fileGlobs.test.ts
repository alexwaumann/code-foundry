// @vitest-environment node
import { describe, expect, it } from "vitest";
import tableJson from "../../../../pluginsdk/unstable/hostkit/testdata/file_globs.json?raw";
import { fileMatcher } from "./fileGlobs";

// The table that Go's test reads (file_globs_test.go): the two engines agree on these names.
const table = JSON.parse(tableJson) as { patterns: { why: string; globs: string[]; pattern: string; match: string[]; miss: string[] }[] };

describe.each(table.patterns)("$why", ({ pattern, match, miss }) => {
  const matches = fileMatcher(pattern);
  it.each(match)("matches %j", (name) => {
    expect(matches(`/repo/dir/${name}`)).toBe(true);
  });
  it.each(miss)("misses %j", (name) => {
    expect(matches(`/repo/dir/${name}`)).toBe(false);
  });
});

it("is every file without a pattern, and the name is the last part of the path", () => {
  expect(fileMatcher("")("/a/b.go")).toBe(true);
  const csv = fileMatcher("^(?:.*\\.csv)$");
  expect(csv("/data.csv/notes.md")).toBe(false);
  expect(csv("/notes.md/data.csv")).toBe(true);
});
