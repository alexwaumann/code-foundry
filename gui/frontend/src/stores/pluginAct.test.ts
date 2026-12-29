import { describe, expect, it, vi } from "vitest";

const actOnSurface = vi.hoisted(() => vi.fn(() => Promise.resolve(3)));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), actOnSurface }));

const { runPageAction, usePluginSurfacesStore } = await import("./pluginSurfaces");

// An act carries the panel's context, so a shared instance (scope pr, project, global)
// knows which thread the click came from.
describe("runPageAction", () => {
  it("sends the watch's panel context with the act", async () => {
    const context = { activeThreadId: "s-viewer", activeProjectId: "p1", activeWorktreePath: "", activeTerminalId: "", activeView: "thread", activeWorkspaceId: "" };
    usePluginSurfacesStore.setState({
      watches: {
        w: { plugin: "hello", surface: "demo", instance: "hello/demo/pr:o/r#1", phase: "live", message: "", pluginState: "running", version: 2, page: null, error: null, notShown: false, neverShown: false, away: false, rejoined: false, opened: { version: 2, preferencesId: undefined }, context },
      },
    });
    expect(await runPageAction("w", "ask-main")).toEqual({ ok: true, data: null });
    expect(actOnSurface).toHaveBeenCalledWith({ plugin: "hello", surface: "demo", instance: "hello/demo/pr:o/r#1", version: 2, action: "ask-main", context });
  });
});
