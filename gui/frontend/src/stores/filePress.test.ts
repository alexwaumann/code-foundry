import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginView } from "@/api/plugin";
import { fileMatcher } from "@/api/fileGlobs";

/**
 * The press on something that opens a file (pressFile) through the whole way to the window's page
 * views: the plugins and the settings as the daemon gives them, packageAhead.ts loading the
 * document of the view that draws files (the chosen one, else the built-in) at idle, and
 * pagePreload.ts mounting it. Only the daemon and the window
 * are stand-ins. filePanel.test.ts has which presses ask; this has that one loads something.
 */
vi.mock("@/api/host", () => ({ inHost: () => true }));
vi.mock("@/api/layout", async (orig) => (await import("@/test/fakeLayout")).fakeLayoutApi(await orig()));
vi.mock("./commands", async (orig) => ({ ...(await orig<typeof import("./commands")>()), watchCommands: vi.fn() }));
const loadAhead = vi.hoisted(() => vi.fn());
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), loadAhead }));

const { rememberPackage } = await import("@/api/packageFiles");
const { startAhead } = await import("@/components/page/packageAhead");
const { dropPreload } = await import("@/components/page/pagePreload");
const { resetFakeLayout, threadSeed } = await import("@/test/fakeLayout");
const { pressFile } = await import("./filePanel");
const { applyPluginEvent, usePluginsStore } = await import("./plugins");
const { useSettingsStore } = await import("./settings");
const { useUiStore } = await import("./ui");

const packets: Record<string, unknown>[] = [];
const mounts = () => packets.filter((p) => p.type === "mount");

/** A plugin whose page draws the file view, for the files `files` names (all when none). */
function viewer(files: readonly string[] = []): PluginView {
  return {
    name: "fv", displayName: "Files", version: "1.0.0", enabled: true, state: "running", needsConsent: false, startedAtMs: 1,
    surfaces: [{
      id: "file", title: "File", icon: "", scope: "file", when: "", provides: "file", showCommand: "plugin.fv.show.file", kind: "plugin.fv.file",
      ...(files.length > 0 && { files, forFile: fileMatcher(`^(?:${files.map((f) => f.replace(".", "\\.").replace("*", ".*")).join("|")})$`) }),
    }],
  } as unknown as PluginView;
}

/** The app's own File Viewer, the built-in for files (builtin.go): it draws every file. */
function builtInViewer(): PluginView {
  return {
    name: "file-viewer", displayName: "File Viewer", version: "1.0.0", enabled: true, state: "running", needsConsent: false, startedAtMs: 1, builtIn: true,
    surfaces: [{ id: "file", title: "File", icon: "", scope: "file", when: "", provides: "file", builtInFor: "file", gallery: true, showCommand: "plugin.file-viewer.show.file", kind: "plugin.file-viewer.file" }],
  } as unknown as PluginView;
}

/** The window with these plugins running and `chosen` in Settings for files, once it has been quiet. */
async function window_(plugins: PluginView[], chosen = "") {
  usePluginsStore.setState(applyPluginEvent(usePluginsStore.getState(), { kind: "snapshot", plugins }));
  useSettingsStore.setState({ snapshot: { values: { "plugins.file_view": chosen } } as never });
  startAhead();
  await vi.advanceTimersByTimeAsync(2000);
}

beforeEach(async () => {
  packets.length = 0;
  vi.stubGlobal("webkit", { messageHandlers: { pageViews: { postMessage: (p: Record<string, unknown>) => { packets.push(p); } } } });
  loadAhead.mockReset().mockImplementation((plugin: string) => {
    rememberPackage(plugin, `${plugin}-session`, { "ui/index.html": { mime: "text/html", data: new TextEncoder().encode("<p>file</p>") } });
    return Promise.resolve({ entry: "ui/index.html", session: `${plugin}-session` });
  });
  await resetFakeLayout(threadSeed("s-1"));
  useUiStore.setState({ selection: { kind: "thread", id: "s-1" } });
  vi.useFakeTimers();
});
afterEach(() => {
  dropPreload();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const file = { project: "repo-cf", base: "/w", path: "src/a.ts" };

it("loads the chosen file viewer's document at the press", async () => {
  await window_([viewer()], "plugin.fv.file");
  expect(loadAhead).toHaveBeenCalledWith("fv", "file", expect.anything());
  pressFile("current", file);
  expect(mounts()).toHaveLength(1);
  expect(mounts()[0]).toMatchObject({ packageSession: "fv-session" });
});

// No built-in for files, as with the mock's built-ins?off=file, and none chosen: the original draws them.
it("loads nothing while the app's own view draws files", async () => {
  await window_([viewer()]);
  expect(loadAhead).not.toHaveBeenCalled();
  pressFile("current", file);
  expect(mounts()).toEqual([]);
});

it("loads nothing for a file that the chosen viewer does not draw", async () => {
  await window_([viewer(["*.csv"])], "plugin.fv.file");
  pressFile("current", file);
  expect(mounts()).toEqual([]);
  pressFile("current", { ...file, path: "data/a.csv" });
  expect(mounts()).toHaveLength(1);
});

it("loads the built-in file viewer's document at the press when none is chosen", async () => {
  await window_([builtInViewer(), viewer()]);
  expect(loadAhead).toHaveBeenCalledWith("file-viewer", "file", expect.anything());
  expect(loadAhead).not.toHaveBeenCalledWith("fv", expect.anything(), expect.anything());
  pressFile("current", file);
  expect(mounts()).toHaveLength(1);
  expect(mounts()[0]).toMatchObject({ packageSession: "file-viewer-session" });
});

it("loads nothing for an HTML file, which the app shows itself, though the built-in draws files", async () => {
  await window_([builtInViewer()]);
  pressFile("current", { ...file, path: "site/index.html" });
  expect(mounts()).toEqual([]);
  pressFile("current", file);
  expect(mounts()).toHaveLength(1);
});

// A file the chosen viewer does not draw is the built-in's: its press never takes the chosen one's document.
it("loads the chosen viewer's document only for the files it draws, with the built-in there", async () => {
  await window_([builtInViewer(), viewer(["*.csv"])], "plugin.fv.file");
  const sessions = () => mounts().map((m) => m.packageSession);
  pressFile("current", file);
  expect(sessions()).not.toContain("fv-session");
  pressFile("current", { ...file, path: "data/a.csv" });
  expect(sessions().at(-1)).toBe("fv-session");
});
