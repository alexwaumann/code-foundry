import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { describe, expect, it } from "vitest";
import { PluginEventSchema, PluginSchema, PluginSecretSchema, PluginState, SurfacePhase, SurfaceUpdateSchema } from "@/gen/codefoundry/v1/plugin_pb";
import { callMs } from "./pageOperations";
import { pageCallMs, toPluginEventView, toPluginView, toSecretView, toSurfaceUpdateView, type PluginPage } from "./plugin";

describe("mapping", () => {
  const plugin = create(PluginSchema, {
    name: "hello",
    displayName: "",
    version: "0.1.0",
    state: PluginState.CRASHED,
    enabled: true,
    restarts: 2,
    nextRestartAt: timestampFromMs(5000),
    surfaces: [{ id: "demo", title: "Hello Demo", icon: "sparkles", scope: "thread", showCommand: "plugin.hello.show.demo", kind: "plugin.hello.demo" }],
  });

  it("maps a plugin, its display name falling back to the name", () => {
    const p = toPluginView(plugin);
    expect(p).toMatchObject({ name: "hello", displayName: "hello", state: "crashed", restarts: 2, nextRestartAtMs: 5000, startedAtMs: null });
    expect(p.surfaces[0]).toEqual({ id: "demo", provides: "", title: "Hello Demo", icon: "sparkles", scope: "thread", when: "", showCommand: "plugin.hello.show.demo", kind: "plugin.hello.demo" });
  });

  it("maps plugin events", () => {
    expect(toPluginEventView(create(PluginEventSchema, { event: { case: "snapshot", value: { plugins: [plugin] } } }))).toMatchObject({ kind: "snapshot", plugins: [{ name: "hello" }] });
    expect(toPluginEventView(create(PluginEventSchema, { event: { case: "removedName", value: "x" } }))).toEqual({ kind: "removed", name: "x" });
    expect(toPluginEventView(create(PluginEventSchema, { event: { case: "availabilityEpoch", value: 7n } }))).toEqual({ kind: "availability", epoch: 7 });
    expect(toPluginEventView(create(PluginEventSchema, {}))).toBeNull();
  });

  it("gives a page without a backend its files, with a decoded entry and binary assets", () => {
    const view = toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "view", value: {
      instance: "pulse/activity/thread:s-1", version: 1n, pageJson: '{"key":"activity","title":"Activity","summary":"Pulse 1.0.0"}',
      frontend: {
        entry: "ui/index.html", packageSession: "installation", backgroundOwner: "test", reads: ["thread.list"], commands: ["thread.pin"], contextJson: '{"threadId":"s-1"}',
        files: {
          "ui/index.html": { mime: "text/html", data: new TextEncoder().encode("<p>→</p>") },
          "ui/icon.png": { mime: "image/png", data: Uint8Array.of(0, 255, 0) },
        },
      },
    } } }));
    expect(view?.kind === "view" && view.page).toEqual({
      key: "ui/index.html", title: "Activity", details: { summary: "Pulse 1.0.0", labels: {} }, html: "<p>→</p>", model: { threadId: "s-1" }, actions: [],
      bundle: { entry: "ui/index.html", packageSession: "installation", backgroundOwner: "test", reads: ["thread.list"], commands: ["thread.pin"], assets: { "ui/icon.png": { mime: "image/png", data: "AP8A" } } },
    });
  });

  it("keeps the preferences a view brought with when its stream opened, and none of a read that did not open one", () => {
    const update = (preferences?: { stateJson: string; sharedJson: string }) => create(SurfaceUpdateSchema, { update: { case: "view", value: {
      instance: "app/board/global", version: 1n, preferencesId: "binding", pageJson: '{"key":"board","title":"Board"}',
      pageAssets: { entry: "ui/index.html", files: { "ui/index.html": { mime: "text/html", data: new TextEncoder().encode("<main></main>") } } },
      ...(preferences && { preferences }),
    } } });
    const page = (u: ReturnType<typeof toSurfaceUpdateView>) => (u?.kind === "view" ? u.page : undefined);
    expect(page(toSurfaceUpdateView(update({ stateJson: '{"fold":[1]}', sharedJson: '{"wrap":true}' }), undefined, "app", 12.5))?.preferences).toEqual({ state: '{"fold":[1]}', shared: '{"wrap":true}', since: 12.5 });
    expect(page(toSurfaceUpdateView(update({ stateJson: "", sharedJson: "" }), undefined, "app"))).not.toHaveProperty("preferences");
    expect(page(toSurfaceUpdateView(update(), undefined, "app", 12.5))).not.toHaveProperty("preferences");
  });

  it("reuses only the document across executable model changes", () => {
    const frame = (n: number, previous?: PluginPage, script?: string) => {
      const entry = "ui/index.html";
      const pageAssets = script && {
        entry, reads: ["thread.list"], commands: ["thread.pin"], files: {
          [entry]: { mime: "text/html", data: new TextEncoder().encode("<main></main>") },
          "ui/app.js": { mime: "text/javascript", data: new TextEncoder().encode(script) },
        },
      };
      const u = toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "view", value: {
        instance: "app/board/global", version: BigInt(n), preferencesId: "binding",
        pageJson: JSON.stringify({ key: "board", title: "Board", model: n, actions: [{ name: String(n), label: "Next" }] }),
        ...(pageAssets && { pageAssets }),
      } } }), previous);
      return u?.kind === "view" ? u.page ?? undefined : undefined;
    };
    const first = frame(1, undefined, "a");
    expect(first).toMatchObject({ html: "<main></main>", model: 1, preferencesId: "binding", bundle: { reads: ["thread.list"], commands: ["thread.pin"], assets: { "ui/app.js": { data: "YQ==" } } } });
    const next = frame(2, first);
    expect(next).toMatchObject({ key: "board", title: "Board", model: 2, actions: ["2"] });
    expect(next?.bundle).toBe(first?.bundle);
    const reload = frame(2, next, "b");
    expect(reload?.bundle).not.toBe(first?.bundle);
    expect(reload?.bundle?.assets["ui/app.js"]?.data).toBe("Yg==");
    expect(frame(2)).toBeUndefined();
  });

  it("maps surface updates", () => {
    expect(toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "state", value: { instance: "i", phase: SurfacePhase.PLUGIN_DOWN, message: "m", pluginState: PluginState.FAILED } } }))).toEqual({
      kind: "state",
      instance: "i",
      phase: "plugin-down",
      message: "m",
      pluginState: "failed",
    });
    expect(toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "toast", value: { instance: "i", level: "weird", text: "t" } } }))).toEqual({ kind: "toast", instance: "i", level: "info", text: "t" });
    for (const level of ["success", "info", "attention", "error"]) {
      expect(toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "toast", value: { instance: "i", level, text: "t" } } }))).toEqual({ kind: "toast", instance: "i", level, text: "t" });
    }
    expect(toSurfaceUpdateView(create(SurfaceUpdateSchema, { update: { case: "toast", value: { instance: "i", level: "success", text: "Note saved", description: "3 lines" } } }))).toEqual({
      kind: "toast",
      instance: "i",
      level: "success",
      text: "Note saved",
      description: "3 lines",
    });
  });
});

describe("secrets", () => {
  it("maps a secret to its name and when it was set, never more", () => {
    expect(toSecretView(create(PluginSecretSchema, { key: "token", updatedAt: timestampFromMs(1_700_000_000_000) }))).toEqual({ key: "token", updatedAtMs: 1_700_000_000_000 });
    expect(toSecretView(create(PluginSecretSchema, { key: "word" }))).toEqual({ key: "word", updatedAtMs: null });
  });
});

describe("pageCallMs", () => {
  // The window waits for the daemon's answer past the daemon's own limit of the call, which for a
  // long action is what it takes: the daemon then says whether its work goes on.
  it("gives an action that takes longer as much more time, and the answer's", () => {
    expect(pageCallMs("tab.close", callMs)).toBe(callMs);
    expect(pageCallMs("pr.close", callMs)).toBe(120_000 + 5_000);
    // An HTML page's call also waits for its question at the window.
    expect(pageCallMs("tab.close", 123_000)).toBe(123_000);
    expect(pageCallMs("project.add", 123_000)).toBe(123_000 + 960_000 - callMs + 5_000);
  });
});
