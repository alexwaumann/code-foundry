import { describe, expect, it } from "vitest";
import { create } from "@bufbuild/protobuf";
import { shallow } from "zustand/shallow";
import { toPluginView, type PluginView } from "@/api/plugin";
import { PluginSchema, PluginState } from "@/gen/codefoundry/v1/plugin_pb";
import { fileMatcher } from "@/api/fileGlobs";
import tableJson from "../../../../internal/store/plugin/testdata/drawn_by.json?raw";
import { viewRoles } from "@/api/viewRoles";
import { applyPluginEvent, usePluginsStore, type PluginsState } from "./plugins";
import { builtInSurface, getViewChoice, pageSurface, providersForView, viewChoice } from "./pluginViews";
import { useSettingsStore } from "./settings";

/** A view chooses between a replacement and its built-in by what the plugins say; the built-in
 * is whatever surface the daemon marks as one (the app's map). */
const surface = (plugin: string, id: string, provides: string, builtInFor = "") => ({
  id, title: id, icon: "", scope: provides === "prs" ? "global" : "pr", when: "", provides, builtInFor: builtInFor || undefined,
  showCommand: `plugin.${plugin}.show.${id}`, kind: `plugin.${plugin}.${id}`,
});
const plugin = (name: string, o: Partial<PluginView>): PluginView => ({
  name, displayName: name, enabled: true, state: "running", needsConsent: false, surfaces: [], ...o,
}) as PluginView;
const views = plugin("views", { builtIn: true, surfaces: [surface("views", "queue", "prs", "prs"), surface("views", "detail", "pr", "pr")] });
const hello = plugin("hello", { surfaces: [surface("hello", "review", "pr")] });
const state = (...plugins: PluginView[]): PluginsState =>
  applyPluginEvent({ byName: {}, order: [], loaded: false, epoch: 0, dirs: null }, { kind: "snapshot", plugins });

describe("a view's choice", () => {
  it("is the original's while the view has no built-in, as before", () => {
    expect(viewChoice(state(hello), "pr", "")).toEqual({ chosen: null, builtIn: null, standIn: "" });
    expect(viewChoice(state({ ...hello, enabled: false }), "pr", "plugin.hello.review")).toEqual({ chosen: null, builtIn: null, standIn: "" });
    expect(viewChoice(state(hello), "pr", "plugin.hello.review").chosen?.kind).toBe("plugin.hello.review");
  });

  it("is the built-in for no choice, or the built-in itself", () => {
    for (const kind of ["", undefined, "plugin.views.detail"]) {
      const c = viewChoice(state(views, hello), "pr", kind);
      expect([c.chosen, c.builtIn?.kind, c.standIn]).toEqual([null, "plugin.views.detail", ""]);
    }
    expect(builtInSurface(state(views), "prs")?.kind).toBe("plugin.views.queue");
    expect(builtInSurface(state(views), "file")).toBeNull();
  });

  it("is a replacement while it can draw, and the built-in standing in for it when it cannot", () => {
    expect(viewChoice(state(views, hello), "pr", "plugin.hello.review")).toMatchObject({ chosen: { kind: "plugin.hello.review" }, standIn: "" });
    for (const down of [{ enabled: false }, { needsConsent: true }, { state: "failed" as const }, { state: "incompatible" as const }]) {
      expect(viewChoice(state(views, { ...hello, ...down }), "pr", "plugin.hello.review")).toMatchObject({ chosen: null, builtIn: { kind: "plugin.views.detail" }, standIn: "plugin.hello.review" });
    }
    expect(viewChoice(state(views), "pr", "plugin.gone.review").standIn).toBe("plugin.gone.review");
  });

  it("of a file view for some files is for those only: the others are drawn as if nothing were chosen", () => {
    const table = { ...surface("csv", "table", "file"), scope: "file", files: ["*.csv"], forFile: fileMatcher("^(?:.*\\.csv)$") };
    const viewer = { ...surface("views", "file", "file", "file"), scope: "file" };
    const csv = plugin("csv", { surfaces: [table] });
    const both = state({ ...views, surfaces: [...views.surfaces, viewer] }, csv);
    expect(viewChoice(both, "file", "plugin.csv.table", false, "/repo/DATA.CSV").chosen?.kind).toBe("plugin.csv.table");
    expect(viewChoice(both, "file", "plugin.csv.table", false, "/repo/notes.md")).toMatchObject({ chosen: null, builtIn: { kind: "plugin.views.file" }, standIn: "" });
    // The built-in stands in only for the files that the chosen plugin is for.
    const down = state({ ...views, surfaces: [...views.surfaces, viewer] }, { ...csv, enabled: false });
    expect(viewChoice(down, "file", "plugin.csv.table", false, "/repo/data.csv").standIn).toBe("plugin.csv.table");
    expect(viewChoice(down, "file", "plugin.csv.table", false, "/repo/notes.md").standIn).toBe("");
  });

  it("of a gallery is a file view with gallery, for all of its images or none", () => {
    const pics = { ...surface("pics", "grid", "file"), scope: "file", gallery: true, files: ["*.png"], forFile: fileMatcher("^(?:.*\\.png)$") };
    const plain = { ...surface("plain", "one", "file"), scope: "file" };
    const viewer = { ...surface("views", "file", "file", "file"), scope: "file", gallery: true };
    const all = state({ ...views, surfaces: [...views.surfaces, viewer] }, plugin("pics", { surfaces: [pics] }), plugin("plain", { surfaces: [plain] }));
    expect(viewChoice(all, "file", "plugin.pics.grid", false, ["/r/a.png", "/r/B.PNG"]).chosen?.kind).toBe("plugin.pics.grid");
    expect(viewChoice(all, "file", "plugin.pics.grid", false, ["/r/a.png", "/r/b.jpg"])).toMatchObject({ chosen: null, builtIn: { kind: "plugin.views.file" }, standIn: "" });
    // A file viewer without gallery draws single files only, and leaves a gallery to the built-in.
    expect(viewChoice(all, "file", "plugin.plain.one", false, "/r/a.jpg").chosen?.kind).toBe("plugin.plain.one");
    expect(viewChoice(all, "file", "plugin.plain.one", false, ["/r/a.jpg"])).toMatchObject({ chosen: null, builtIn: { kind: "plugin.views.file" } });
  });

  it("of a file view for some files stays the same surface when its plugin is sent again", () => {
    const proto = () => create(PluginSchema, {
      name: "csv", displayName: "CSV", enabled: true, state: PluginState.RUNNING,
      surfaces: [{ id: "table", title: "Table", scope: "file", provides: "file", kind: "plugin.csv.table", files: ["*.csv"], filesPattern: "^(?:.*\\.csv)$" }],
    });
    const chosen = (p: PluginView) => viewChoice(state(p), "file", "plugin.csv.table", false, "/repo/a.csv").chosen;
    const [first, again] = [chosen(toPluginView(proto())), chosen(toPluginView(proto()))];
    expect(first?.forFile?.("/repo/a.csv")).toBe(true);
    expect(shallow(first, again)).toBe(true);
  });

  it("only a plugin the daemon says is built in has a built-in surface, and it is no replacement", () => {
    expect(builtInSurface(state({ ...views, builtIn: false }), "pr")).toBeNull();
    expect(providersForView(state(views, hello), "pr").map((p) => p.name)).toEqual(["hello"]);
  });
});

/** internal/store/plugin/testdata/drawn_by.json, which Go's TestDrawnByFiles and the mock's drawnBy test read too. */
interface DrawnByTable {
  plugins: { name: string; builtIn?: string; enabled?: boolean; failed?: boolean; surfaces: { id: string; provides: string; files?: string[]; pattern?: string }[] }[];
  cases: { why: string; chosen: string; path: string | null; noBuiltIn?: boolean; want: string }[];
}
const drawnByTable = JSON.parse(tableJson) as DrawnByTable;

// The window draws a File tab of a file with what the daemon grants that file's reads to (Snapshot.DrawnBy).
describe("what draws a File tab of a file, as the daemon says", () => {
  const all = drawnByTable.plugins.map((p) => toPluginView(create(PluginSchema, {
    name: p.name, displayName: p.name, builtIn: p.builtIn !== undefined, enabled: p.enabled !== false, state: p.failed ? PluginState.FAILED : PluginState.RUNNING,
    surfaces: p.surfaces.map((s) => ({ id: s.id, title: s.id, scope: "file", provides: s.provides, kind: `plugin.${p.name}.${s.id}`, builtInFor: p.builtIn ?? "", files: s.files ?? [], filesPattern: s.pattern ?? "" })),
  })));
  it.each(drawnByTable.cases)("$why", ({ chosen, path, noBuiltIn, want }) => {
    const c = viewChoice(state(...all.filter((p) => !(noBuiltIn && p.builtIn))), "file", chosen, false, path ?? undefined);
    expect(c.chosen?.kind ?? c.builtIn?.kind ?? "").toBe(want);
  });
});

describe("what draws a view, for code outside React", () => {
  const set = (kind: string, ...plugins: PluginView[]) => {
    usePluginsStore.setState(state(...plugins));
    useSettingsStore.setState({ snapshot: { values: { [viewRoles.pr.setting]: kind } } as never });
  };

  it("is the page of the chosen plugin, else of the built-in, else none for the original", () => {
    set("plugin.hello.review", views, hello);
    expect(pageSurface(getViewChoice("pr"))?.kind).toBe("plugin.hello.review");
    set("plugin.hello.review", views, { ...hello, enabled: false });
    expect(getViewChoice("pr")).toMatchObject({ chosen: null, standIn: "plugin.hello.review" });
    expect(pageSurface(getViewChoice("pr"))?.kind).toBe("plugin.views.detail");
    set("", views);
    expect(pageSurface(getViewChoice("pr"))?.kind).toBe("plugin.views.detail");
    set("", hello);
    expect(pageSurface(getViewChoice("pr"))).toBeNull();
  });
});
