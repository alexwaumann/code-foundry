// @vitest-environment node
import { expect, it } from "vitest";
import data from "../../../pluginsdk/unstable/hostkit/testdata/file_globs.json";
import { fileGlobProblem, fileGlobsPattern } from "./fileGlobs";
import { HOME } from "./filesystem";
import { placeTarget } from "./pluginPages";
import { loadManifest } from "./pluginSource";
import { PROTOCOL } from "./pluginValidate";

// The table of Go's test (hostkit/file_globs_test.go): the mock says what the daemon says.
const table = data as { patterns: { why: string; globs: string[]; pattern: string }[]; refused: { glob: string; problem: string }[] };

it.each(table.patterns)("makes the daemon's pattern: $why", ({ globs, pattern }) => {
  for (const g of globs) expect(fileGlobProblem(g)).toBe("");
  expect(fileGlobsPattern(globs)).toBe(pattern);
});

it.each(table.refused)("refuses $glob as the daemon does", ({ glob, problem }) => {
  expect(fileGlobProblem(glob)).toBe(problem);
});

it("loads a manifest's files with the daemon's words for a wrong one", () => {
  const surface = (files: unknown) => JSON.stringify({ name: "csv", protocol: PROTOCOL, version: "1.0.0", surfaces: [{ id: "table", title: "Table", scope: "file", provides: "file", entry: "ui/index.html", files }] });
  const ok = loadManifest(surface(["*.csv", "*.tsv"]), "csv", "9.9.9");
  expect([ok.err, ok.m.surfaces[0]?.files]).toEqual(["", ["*.csv", "*.tsv"]]);
  const { err } = loadManifest(surface(["docs/*.md", "*.MD", "*.md"]), "csv", "9.9.9");
  expect(err).toContain('surfaces[0].files[0]: "docs/*.md" is a path: a glob matches a file\'s name, such as *.md');
  expect(err).toContain('surfaces[0].files[2]: "*.md" declared twice (case does not count)');
});

it("refuses a file view the files that it is not for", () => {
  const deps = { checkout: () => undefined };
  const files = { id: "table", globs: ["*.csv", "*.tsv"] };
  expect(placeTarget("file", ["file"], "file:/r/DATA.CSV", "", deps, undefined, { id: files.id, provides: "file", globs: files.globs }).context).toEqual({ path: "/r/DATA.CSV", home: HOME });
  expect(() => placeTarget("file", ["file"], "file:/r/notes.md", "", deps, undefined, { id: files.id, provides: "file", globs: files.globs })).toThrow("invalid argument: table is for *.csv, *.tsv: notes.md is not one of them");
});

it("tells files left out from an empty list, as Go's nil", () => {
  const manifest = (surface: object) => JSON.stringify({ name: "csv", protocol: PROTOCOL, version: "1.0.0", surfaces: [{ id: "table", title: "Table", scope: "file", provides: "file", entry: "ui/index.html", ...surface }] });
  expect(loadManifest(manifest({}), "csv", "9.9.9").err).toBe("");
  expect(loadManifest(manifest({ files: null }), "csv", "9.9.9").err).toBe("");
  expect(loadManifest(manifest({ files: [] }), "csv", "9.9.9").err).toContain("surfaces[0].files: empty: leave files out for every file");
});
