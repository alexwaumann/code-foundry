import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PluginView } from "@/api/plugin";
import type { SurfaceManifest } from "@/stores/plugins";

vi.mock("@/api/host", () => ({ inHost: () => true }));
vi.mock("@/stores/commands", () => ({ watchCommands: vi.fn(), refreshCommands: vi.fn() }));
// The pull request views are drawn by the prs plugin's pages, the file view by the app.
vi.mock("@/stores/pluginViews", () => ({
  getViewChoice: (view: string) => view,
  pageSurface: (view: string) => ({ prs: { plugin: "prs", id: "queue" }, pr: { plugin: "prs", id: "detail" }, diff: { plugin: "prs", id: "detail" } } as Record<string, unknown>)[view] ?? null,
}));
const loadAhead = vi.fn();
vi.mock("@/api/plugin", () => ({ loadAhead: (...a: unknown[]) => loadAhead(...a) as unknown }));

const bytes = (s: string) => new TextEncoder().encode(s);
const files = { "ui/index.html": { mime: "text/html", data: bytes("<p>pr</p>") } };

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  loadAhead.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

/** The module afresh, with the plugins store as the daemon reported it (loaded) and prs in run `run` of version 1.0.0. */
async function start(run: number | null) {
  const packages = await import("@/api/packageFiles");
  const { usePluginsStore } = await import("@/stores/plugins");
  const ahead = await import("./packageAhead");
  const { documentSource } = await import("@/components/plugin/documentSource");
  // One package session for each run of the plugin, which all its surfaces share.
  loadAhead.mockImplementation((plugin: string) => {
    const p = usePluginsStore.getState().byName[plugin];
    const s = `${plugin}-${p?.version ?? ""}-${String(p?.startedAtMs)}`;
    packages.rememberPackage(plugin, s, files);
    return Promise.resolve({ entry: "ui/index.html", session: s });
  });
  const runs = (r: number | null, version = "1.0.0") => {
    usePluginsStore.setState({ loaded: true, byName: r === null ? {} : { prs: { name: "prs", version, state: "running", startedAtMs: r } as PluginView } });
  };
  runs(run);
  ahead.startAhead();
  await vi.advanceTimersByTimeAsync(2000);
  return { ahead, pkg: packages, runs, srcDoc: documentSource("<p>pr</p>", { entry: "ui/index.html" }) };
}

const detail = { plugin: "prs", id: "detail" } as SurfaceManifest;

it("asks at idle for the document of each view that a plugin's page draws, once a surface", async () => {
  const { ahead, srcDoc } = await start(1);
  expect(loadAhead.mock.calls.map(([p, s]) => `${String(p)}/${String(s)}`).sort()).toEqual(["prs/detail", "prs/queue"]);
  expect(ahead.aheadSource(detail)).toEqual({ srcDoc, session: "prs-1.0.0-1", assets: {} });
});

it("lets go of a plugin's documents when it is updated, and asks for the new one; of its files too when it stops", async () => {
  const { ahead, pkg, runs } = await start(1);
  runs(2, "1.1.0");
  expect(ahead.aheadSource(detail)).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ahead.aheadSource(detail)?.session).toBe("prs-1.1.0-2");
  expect(pkg.heldPackage("prs")).toBe("prs-1.1.0-2");
  runs(null);
  await vi.advanceTimersByTimeAsync(2000);
  expect([ahead.aheadSource(detail), pkg.heldPackage("prs")]).toEqual([null, ""]);
});

it("asks again after a restart at the same version: of the plugin, or of the daemon that comes back", async () => {
  const { ahead, runs } = await start(1);
  runs(2);
  expect(ahead.aheadSource(detail)).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(ahead.aheadSource(detail)?.session).toBe("prs-1.0.0-2");
  // The daemon went: the store loses its plugins until the snapshot of the new daemon.
  const { usePluginsStore } = await import("@/stores/plugins");
  usePluginsStore.setState({ loaded: false, byName: {} });
  runs(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(ahead.aheadSource(detail)?.session).toBe("prs-1.0.0-3");
});

it("asks again when a tab's view brings a newer package of the plugin, or a tab's page had another", async () => {
  const { ahead, pkg } = await start(1);
  loadAhead.mockClear();
  pkg.rememberPackage("prs", "prs-newer", files);
  expect(ahead.aheadSource(detail)?.session).toBe("prs-1.0.0-1");
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(2);
  loadAhead.mockClear();
  ahead.staleAhead("prs-1.0.0-1");
  expect(ahead.aheadSource(detail)).toBeNull();
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(2);
});

it("keeps a refusal for the plugin's run, and asks a run after it again; a daemon it cannot reach, at the next change", async () => {
  const { ConnectError, Code } = await import("@connectrpc/connect");
  const { runs } = await start(1);
  loadAhead.mockRejectedValue(new ConnectError("prs has no running page package", Code.FailedPrecondition));
  runs(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(4);
  runs(2);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(4);
  loadAhead.mockRejectedValue(new ConnectError("unreachable", Code.Unavailable));
  runs(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(6);
  runs(3);
  await vi.advanceTimersByTimeAsync(2000);
  expect(loadAhead).toHaveBeenCalledTimes(8);
});

it("lets go of the files that a view brought, of a plugin that stopped, and keeps them while what runs is not known", async () => {
  const { pkg } = await start(null);
  const { usePluginsStore } = await import("@/stores/plugins");
  pkg.rememberPackage("reader", "r-1", {});
  usePluginsStore.setState({ loaded: false, byName: {} });
  await vi.advanceTimersByTimeAsync(2000);
  expect(pkg.heldPackage("reader")).toBe("r-1");
  usePluginsStore.setState({ loaded: true });
  await vi.advanceTimersByTimeAsync(2000);
  expect(pkg.heldPackage("reader")).toBe("");
});
