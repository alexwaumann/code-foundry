// @vitest-environment node
import { expect, it } from "vitest";
import data from "../../../internal/store/plugin/testdata/drawn_by.json";
import { drawnBy } from "./drawnBy";
import { fileGlobsPattern } from "./fileGlobs";

/** internal/store/plugin/testdata/drawn_by.json, which Go's TestDrawnByFiles and the window's viewChoice test read too. */
interface DrawnByTable {
  plugins: { name: string; builtIn?: string; enabled?: boolean; failed?: boolean; surfaces: { id: string; provides: string; files?: string[]; pattern?: string }[] }[];
  cases: { why: string; chosen: string; path: string | null; noBuiltIn?: boolean; want: string }[];
}
const table = data as DrawnByTable;

it.each(table.plugins.flatMap((p) => p.surfaces.filter((s) => s.files)))("makes the pattern the window is sent for $files", ({ files = [], pattern }) => {
  expect(fileGlobsPattern(files)).toBe(pattern);
});

it.each(table.cases)("$why", ({ chosen, path, noBuiltIn, want }) => {
  const plugins = table.plugins.filter((p) => !(noBuiltIn && p.builtIn));
  const pluginOf = (name: string) => {
    const p = plugins.find((x) => x.name === name);
    return p && { runs: p.enabled !== false && !p.failed, surfaces: p.surfaces.map((s) => ({ ...s, scope: "file" })) };
  };
  const builtIn = plugins.find((p) => p.builtIn === "file");
  const builtInKind = builtIn?.surfaces[0] ? `plugin.${builtIn.name}.${builtIn.surfaces[0].id}` : "";
  expect(drawnBy(pluginOf, builtInKind, "file", chosen, path ?? undefined)).toBe(want);
});
