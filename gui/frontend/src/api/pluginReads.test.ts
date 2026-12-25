import { beforeEach, expect, it, vi } from "vitest";
import { invokeCommand } from "./command";
import { actOnSurface, browsePlugins, listPlugins, listPluginSecrets, pluginEnvironments } from "./plugin";
import { read } from "./reads";

vi.mock("./reads", () => ({ read: vi.fn(), WINDOW: { activeView: "window" } }));
vi.mock("./command", async (orig) => ({ ...(await orig<typeof import("./command")>()), invokeCommand: vi.fn() }));

const readMock = vi.mocked(read);
const invokeMock = vi.mocked(invokeCommand);

beforeEach(() => {
  readMock.mockReset();
  invokeMock.mockReset();
});

it("maps plugin.list's record to the view the event stream gives", async () => {
  readMock.mockResolvedValueOnce({
    pluginsDir: "/p", dataDir: "/d",
    items: [{
      name: "hello", displayName: "", state: "running", enabled: true, needsConsent: false, issues: [], restarts: 1, updateAvailable: false, logPath: "/l",
      startedAt: "2026-12-25T10:00:00Z", commands: [{ name: "plugin.hello.greet", title: "Greet", menus: [] }],
      surfaces: [{ id: "main", title: "Main", scope: "global", showCommand: "plugin.hello.open-main", kind: "plugin.hello.main", builtInFor: "" }],
      wakes: [], skills: [], install: { kind: "registry", source: "r", version: "1.0.0" }, heldUpdate: { version: "2.0.0", hostVersion: "0.30.0" },
    }],
  } as never);
  const [p] = await listPlugins();
  expect(p).toMatchObject({
    name: "hello", displayName: "hello", version: "", state: "running", lastError: "", startedAtMs: Date.parse("2026-12-25T10:00:00Z"), nextRestartAtMs: null,
    commands: [{ name: "plugin.hello.greet", title: "Greet", description: "" }],
    surfaces: [{ id: "main", builtInFor: undefined, icon: "", when: "", provides: "" }],
    install: { kind: "registry", sha256: "", installedAtMs: null }, heldUpdate: { version: "2.0.0", minHostVersion: "", hostVersion: "0.30.0" }, needsUpdate: null,
  });
});

it("reads the environments that plugins add from plugin.list, for those that add one", async () => {
  readMock.mockResolvedValueOnce({
    items: [{ environment: { plugin: "a", variables: ["TOKEN"], pathPrepend: [], addDirs: ["/x"], issues: [], scope: { projects: ["p1"] } } }, {}],
  } as never);
  expect(await pluginEnvironments()).toEqual([{ plugin: "a", env: ["TOKEN"], pathPrepend: [], addDirs: ["/x"], scope: { projects: ["p1"], noProject: false }, issues: [], updatedAtMs: null }]);
  expect(readMock).toHaveBeenCalledWith("plugin.list", {}, expect.objectContaining({ select: ["items.environment"] }));
});

it("browses the registries with plugin.search, which says the installed version", async () => {
  readMock.mockResolvedValueOnce({
    platform: "darwin/arm64",
    registries: [{ url: "https://r", plugins: 1, issues: [] }],
    entries: [{ name: "hello", displayName: "Hello", version: "2.0.0", protocol: 2, registry: "https://r", available: true, relation: "update", installedVersion: "1.0.0", artifacts: [] }],
  } as never);
  const b = await browsePlugins(true);
  expect(readMock).toHaveBeenCalledWith("plugin.search", { fresh: true }, expect.anything());
  expect(b.entries[0]).toMatchObject({ installedVersion: "1.0.0", relation: "update", installedFrom: "", needsHost: null, repo: "" });
  expect(b.registries[0]).toEqual({ url: "https://r", fetchedAtMs: null, cached: false, error: "", plugins: 1, issues: [] });
});

it("lists a plugin's secrets by name with the origin a fetch may send each to", async () => {
  invokeMock.mockResolvedValueOnce({ resultJson: JSON.stringify({ items: [{ key: "b", updatedAt: "2026-12-25T10:00:00Z" }, { key: "a", serviceOrigin: "https://api.x" }] }) } as never);
  expect(await listPluginSecrets("hello")).toEqual([
    { key: "a", updatedAtMs: null, serviceOrigin: "https://api.x" },
    { key: "b", updatedAtMs: Date.parse("2026-12-25T10:00:00Z") },
  ]);
});

it("acts on the instance on screen with the panel's context", async () => {
  invokeMock.mockResolvedValueOnce({ resultJson: JSON.stringify({ instance: "hello/main/global", phase: "live", pageErrors: [], version: 5, acted: "go" }) } as never);
  const context = { activeView: "thread", activeThreadId: "s-1", activeProjectId: "", activeWorktreePath: "", activeTerminalId: "", activeWorkspaceId: "" };
  expect(await actOnSurface({ plugin: "hello", surface: "main", instance: "hello/main/global", version: 4, action: "go", context })).toBe(5);
  expect(invokeMock).toHaveBeenCalledWith("plugin.act", context, { plugin: "hello", view: "main", action: "go", instance: "hello/main/global", version: "4" }, expect.anything());
});
