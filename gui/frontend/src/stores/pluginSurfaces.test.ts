import { describe, expect, it } from "vitest";
import { applySurfaceUpdate, emptyEntry, pluginToastNotice, type SurfaceEntry } from "./pluginSurfaces";

const entry = emptyEntry({ plugin: "hello", surface: "demo" });
const page = { key: "demo", title: "Demo", html: "<p>demo</p>", details: { labels: {} } };

describe("applySurfaceUpdate", () => {
  it("takes the state, then pages; a page clears a stream error", () => {
    let e = applySurfaceUpdate({ ...entry, error: "gone" }, { kind: "state", instance: "hello/demo/thread:s-1", phase: "opening", message: "", pluginState: "running" });
    expect(e).toMatchObject({ instance: "hello/demo/thread:s-1", phase: "opening", error: null });
    e = applySurfaceUpdate({ ...e, error: "gone" }, { kind: "view", instance: "hello/demo/thread:s-1", version: 2, page });
    expect(e).toMatchObject({ version: 2, page, error: null });
    expect(applySurfaceUpdate(e, { kind: "toast", instance: "", level: "info", text: "saved" })).toBe(e);
  });

  it("drops the page with its instance when the target is another one now", () => {
    const e = { ...entry, instance: "reader/file/file:1:/w/a.ts", phase: "live" as const, version: 4, page };
    const live = { kind: "state", phase: "live", message: "", pluginState: "running" } as const;
    expect(applySurfaceUpdate(e, { ...live, instance: "reader/file/file:2:/w/a.ts" })).toMatchObject({ instance: "reader/file/file:2:/w/a.ts", version: 0, page: null });
    for (const instance of [e.instance, ""]) expect(applySurfaceUpdate(e, { ...live, instance })).toMatchObject({ instance: e.instance, version: 4, page });
    expect(applySurfaceUpdate({ ...e, instance: "" }, { ...live, instance: e.instance })).toMatchObject({ version: 4, page });
  });

  // PluginSurface shows a page while it is live or away: the document stays across the new run.
  it("keeps a page that its stream lost on screen until its new run is live, its document with it", () => {
    const instance = "file-viewer/file/file:1:/w/a.ts";
    const bundle = (packageSession: string) => ({ entry: "ui/index.html", assets: { "ui/index.html": { mime: "text/html", data: "PGgxPg==" } }, packageSession });
    const was = { ...page, preferencesId: "page:a", bundle: bundle("run-1") };
    const state = (phase: "opening" | "live") => ({ kind: "state", instance, phase, message: "", pluginState: "running" }) as const;
    // As withoutStream leaves it when the daemon goes.
    let e: SurfaceEntry = { ...entry, instance, phase: "live", version: 3, page: was, opened: { version: 3, preferencesId: "page:a" }, error: "the surface's stream ended", away: true };
    // Its live state before its view, as a plugin that starts with the daemon sends: still away.
    expect(applySurfaceUpdate(e, state("live"))).toMatchObject({ phase: "live", away: true });
    e = applySurfaceUpdate(e, state("opening"));
    expect(e).toMatchObject({ phase: "opening", away: true });
    e = applySurfaceUpdate(e, { kind: "view", instance, version: 1, page: { ...was, bundle: bundle("run-2") } });
    expect(e).toMatchObject({ phase: "opening", away: true, version: 1, opened: { version: 3 } });
    expect(e.page?.bundle?.packageSession).toBe("run-1");
    e = applySurfaceUpdate(e, state("live"));
    expect(e).toMatchObject({ phase: "live", away: false, version: 1, opened: { version: 3 } });
  });
});

describe("pluginToastNotice", () => {
  it.each([
    ["success", "success"],
    ["info", "info"],
    ["attention", "warning"],
    ["error", "error"],
  ] as const)("a plugin's %s toast is the app's %s, its text the title", (level, want) => {
    expect(pluginToastNotice({ kind: "toast", instance: "i", level, text: "Note saved" })).toEqual({ level: want, title: "Note saved" });
  });

  it("a description goes under the title", () => {
    expect(pluginToastNotice({ kind: "toast", instance: "i", level: "success", text: "Note saved", description: "3 lines in notes.md" })).toEqual({
      level: "success",
      title: "Note saved",
      description: "3 lines in notes.md",
    });
  });
});
