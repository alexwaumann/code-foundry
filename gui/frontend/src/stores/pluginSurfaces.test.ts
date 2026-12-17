import { describe, expect, it } from "vitest";
import { applySurfaceUpdate, emptyEntry, pluginToastNotice } from "./pluginSurfaces";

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
