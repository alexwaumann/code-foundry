import { beforeEach, describe, expect, it, vi } from "vitest";
import type { InstallProgressView } from "@/api/plugin";
import { confirmPresenter, useConfirmStore, type ConfirmAnswer } from "./confirm";

const m = vi.hoisted(() => ({ browse: vi.fn(), runCommand: vi.fn(), runCommandForResult: vi.fn() }));
vi.mock("@/api/plugin", async (orig) => ({ ...(await orig<typeof import("@/api/plugin")>()), browsePlugins: m.browse }));
vi.mock("./commands", () => ({ runCommand: m.runCommand, runCommandForResult: m.runCommandForResult }));

const { loadBrowse, applyInstallProgress, dismissInstallFailure, failedProgress, installPlugin, onInstallProgress, onRegistryEpoch, uninstallPlugin, usePluginRegistryStore, dismissPluginFailure, runPluginAction, updatePlugin } = await import("./pluginRegistry");

beforeEach(() => {
  for (const f of Object.values(m)) f.mockReset();
  m.browse.mockResolvedValue({ entries: [], registries: [], platform: "darwin/arm64" });
  m.runCommand.mockResolvedValue(true);
  usePluginRegistryStore.setState({ progress: {}, busy: {} });
  useConfirmStore.setState({ pending: null });
});

const step = (phase: InstallProgressView["phase"], name = "hello", ref = "hello"): InstallProgressView => ({ ref, name, version: "0.1.0", phase, message: phase, bytes: 0 });

describe("applyInstallProgress", () => {
  it("keeps the latest step per plugin, drops it when done, keeps a failure", () => {
    let s = applyInstallProgress({}, step("resolving", "", "hello"));
    expect(Object.keys(s)).toEqual(["hello"]);
    s = applyInstallProgress(s, step("downloading"));
    expect(s.hello?.phase).toBe("downloading");
    s = applyInstallProgress(s, step("failed"));
    expect(s.hello?.phase).toBe("failed");
    s = applyInstallProgress(s, step("done"));
    expect(s).toEqual({});
  });

  it("moves a step keyed by its ref to the resolved name", () => {
    const s = applyInstallProgress(applyInstallProgress({}, step("resolving", "", "o/repo")), step("downloading", "repo-plugin", "o/repo"));
    expect(Object.keys(s)).toEqual(["repo-plugin"]);
  });
});

describe("failedProgress", () => {
  it.each([
    ["keeps the daemon's failed step", { hello: { ...step("failed"), message: "checksum mismatch" } }, "command error", { phase: "failed", message: "checksum mismatch" }],
    ["puts the command's error on a step in flight", { hello: step("downloading") }, "no plugin \"hello\" in the registries", { phase: "failed", message: 'no plugin "hello" in the registries' }],
    ["puts the command's error where nothing was", {}, "gh: not logged in", { phase: "failed", message: "gh: not logged in" }],
    ["drops the step when the user declined (no error)", { hello: step("resolving") }, "", undefined],
    ["drops the step the daemon failed to ask, once the user declined", { hello: step("failed") }, "", undefined],
  ])("%s", (_name, before, error, want) => {
    const s = failedProgress(before, "hello", error);
    if (want === undefined) expect(s.hello).toBeUndefined();
    else expect(s.hello).toMatchObject(want);
  });
});

describe("dismissInstallFailure", () => {
  it("takes a failure away and leaves a step in flight", () => {
    usePluginRegistryStore.setState({ progress: { hello: step("failed"), other: step("downloading", "other", "other") } });
    dismissInstallFailure("hello");
    dismissInstallFailure("other");
    expect(Object.keys(usePluginRegistryStore.getState().progress)).toEqual(["other"]);
  });
});

it("ignores the stale installed state when a removal overtakes a catalog read", async () => {
  let finish!: (value: unknown) => void;
  const first = new Promise<unknown>((resolve) => {
    finish = resolve;
  });
  const removed = { platform: "", entries: [{ name: "sample", relation: "not-installed" }], registries: [] };
  m.browse.mockReturnValueOnce(first).mockResolvedValueOnce(removed);
  const pending = loadBrowse(false, ["sample"]);
  await loadBrowse(false, []);
  finish({ ...removed, entries: [{ name: "sample", relation: "installed" }] });
  await pending;
  expect(usePluginRegistryStore.getState().browse).toEqual(removed);
});

describe("installPlugin", () => {
  it("restores a bundled package without starting it or reusing its consent", async () => {
    m.runCommandForResult.mockResolvedValue({ message: "", resultJson: JSON.stringify({ plugin: { name: "sample", install: { kind: "bundled" } }, changed: true }) });
    await installPlugin("sample");
    expect(m.runCommandForResult).toHaveBeenCalledWith("plugin.install", { ref: "sample" }, expect.objectContaining({ quiet: true }));
    expect(m.runCommand).not.toHaveBeenCalled();
    expect(m.browse).toHaveBeenCalled();
  });

  const installed = (enabled: boolean) => ({ message: "", resultJson: JSON.stringify({ plugin: { name: "gh-actions", version: "0.1.0", enabled }, changed: true }) });

  it("runs plugin.install for the ref, clears the row's progress, then enables it (whose consent asks first)", async () => {
    let during: InstallProgressView | undefined;
    m.runCommandForResult.mockImplementation(() => {
      during = usePluginRegistryStore.getState().progress["gh-actions"];
      return Promise.resolve(installed(false));
    });
    await installPlugin("gh-actions");
    expect(m.runCommandForResult).toHaveBeenCalledWith("plugin.install", { ref: "gh-actions" }, expect.objectContaining({ quiet: true }));
    expect(during?.phase).toBe("resolving");
    expect(usePluginRegistryStore.getState().progress).toEqual({});
    expect(usePluginRegistryStore.getState().busy).toEqual({});
    // The row shows it enabled: no success toast.
    expect(m.runCommand).toHaveBeenCalledWith("plugin.enable", { plugin: "gh-actions" }, undefined, { inView: true });
    expect(m.browse).toHaveBeenCalled();
  });

  it("does not enable what is enabled already", async () => {
    m.runCommandForResult.mockResolvedValue(installed(true));
    await installPlugin("gh-actions");
    expect(m.runCommand).not.toHaveBeenCalled();
  });

  it("a failure keeps the daemon's words for the row; the next try starts over and clears them", async () => {
    const words = "gh-actions: no build for darwin/arm64 in release v0.1.0";
    m.runCommandForResult.mockImplementation((_n: string, _a: unknown, opts: { onError?: (m: string) => void }) => {
      opts.onError?.(words);
      return Promise.resolve(null);
    });
    await installPlugin("gh-actions");
    expect(usePluginRegistryStore.getState().progress["gh-actions"]).toMatchObject({ phase: "failed", message: words });
    expect(m.runCommand).not.toHaveBeenCalled();

    let during: InstallProgressView | undefined;
    m.runCommandForResult.mockImplementation(() => {
      during = usePluginRegistryStore.getState().progress["gh-actions"];
      return Promise.resolve(installed(false));
    });
    await installPlugin("gh-actions");
    expect(during?.phase).toBe("resolving");
    expect(usePluginRegistryStore.getState().progress["gh-actions"]).toBeUndefined();
    expect(m.runCommand).toHaveBeenCalledWith("plugin.enable", { plugin: "gh-actions" }, undefined, { inView: true });
  });
});

describe("uninstallPlugin", () => {
  const ask = (purge: string) => confirmPresenter("plugin.uninstall")?.({ title: "", message: "Uninstall?", confirmLabel: "", command: "plugin.uninstall", args: { plugin: "test-watcher", purge } });

  it("runs plugin.uninstall with the purge choice and answers its daemon confirm itself: no second dialog", async () => {
    let answered: ConfirmAnswer | undefined;
    m.runCommandForResult.mockImplementation(async () => {
      answered = await ask("true");
      return { message: "", resultJson: "" };
    });
    await uninstallPlugin("test-watcher", true);
    expect(m.runCommandForResult).toHaveBeenCalledWith("plugin.uninstall", { plugin: "test-watcher", purge: "true" }, expect.anything());
    expect(answered).toBe(true);
    expect(useConfirmStore.getState().pending).toBeNull();
  });

  it("from anywhere else (the palette), the generic confirm asks", () => {
    void ask("false");
    expect(useConfirmStore.getState().pending?.options.text).toBe("Uninstall?");
  });
});

describe("the daemon's plugin events", () => {
  it("an install step lands under its row", () => {
    onInstallProgress({ ref: "gh-actions", name: "gh-actions", version: "0.1.0", phase: "downloading", message: "", bytes: 2_621_440 });
    expect(usePluginRegistryStore.getState().progress["gh-actions"]).toMatchObject({ phase: "downloading", bytes: 2_621_440 });
    onInstallProgress({ ref: "gh-actions", name: "gh-actions", version: "0.1.0", phase: "done", message: "", bytes: 0 });
    expect(usePluginRegistryStore.getState().progress).toEqual({});
  });

  it("a new registry epoch re-reads Browse once it has been read (a registry setting changed)", () => {
    vi.useFakeTimers();
    try {
      usePluginRegistryStore.setState({ browse: null, epoch: 0 });
      onRegistryEpoch(1);
      vi.advanceTimersByTime(200);
      expect(m.browse).not.toHaveBeenCalled();

      usePluginRegistryStore.setState({ browse: { entries: [], registries: [], platform: "darwin/arm64" } });
      onRegistryEpoch(2);
      onRegistryEpoch(2);
      vi.advanceTimersByTime(200);
      expect(m.browse).toHaveBeenCalledTimes(1);
      expect(usePluginRegistryStore.getState().epoch).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("a row's actions", () => {
  const fails = (message: string) => (_n: string, _a: unknown, opts: { onError?: (m: string) => void }) => {
    opts.onError?.(message);
    return Promise.resolve(null);
  };

  beforeEach(() => {
    usePluginRegistryStore.setState({ busy: {}, failures: {} });
    m.runCommandForResult.mockReset().mockResolvedValue({ message: "", resultJson: "" });
  });

  it.each([
    ["enable", "plugin.enable", { plugin: "hello" }],
    ["disable", "plugin.enable", { plugin: "hello", enabled: "false" }],
    ["restart", "plugin.restart", { plugin: "hello" }],
  ] as const)("%s is busy while it runs, then not, with no success toast (the row shows it)", async (action, command, args) => {
    let during: string | undefined;
    m.runCommandForResult.mockImplementation(() => {
      during = usePluginRegistryStore.getState().busy.hello;
      return Promise.resolve({ message: "", resultJson: "" });
    });
    expect(await runPluginAction("hello", action)).toBe(true);
    expect(during).toBe(action);
    expect(m.runCommandForResult).toHaveBeenCalledWith(command, args, expect.objectContaining({ inView: true }));
    expect(usePluginRegistryStore.getState().busy.hello).toBeUndefined();
  });

  it("a failure stays under the row until the next try or a dismiss", async () => {
    m.runCommandForResult.mockImplementationOnce(fails("it would not start"));
    expect(await runPluginAction("hello", "restart")).toBe(false);
    expect(usePluginRegistryStore.getState().failures.hello).toEqual({ action: "restart", message: "it would not start" });
    await runPluginAction("hello", "restart");
    expect(usePluginRegistryStore.getState().failures.hello).toBeUndefined();
    m.runCommandForResult.mockImplementationOnce(fails("again"));
    await runPluginAction("hello", "restart");
    dismissPluginFailure("hello");
    expect(usePluginRegistryStore.getState().failures.hello).toBeUndefined();
  });

  it("a declined consent is no failure", async () => {
    m.runCommandForResult.mockResolvedValue(null);
    expect(await runPluginAction("hello", "enable")).toBe(false);
    expect(usePluginRegistryStore.getState().failures.hello).toBeUndefined();
  });

  it("a row already busy is left alone", async () => {
    usePluginRegistryStore.setState({ busy: { hello: "update" } });
    expect(await runPluginAction("hello", "disable")).toBe(false);
    expect(m.runCommandForResult).not.toHaveBeenCalled();
  });

  it("updatePlugin runs with no success toast (the row shows the version) and keeps a failure", async () => {
    expect(await updatePlugin("hello")).toBe(true);
    expect(m.runCommandForResult).toHaveBeenCalledWith("plugin.update", { plugin: "hello" }, expect.objectContaining({ inView: true }));
    m.runCommandForResult.mockImplementationOnce(fails("offline"));
    expect(await updatePlugin("hello")).toBe(false);
    expect(usePluginRegistryStore.getState().failures.hello).toEqual({ action: "update", message: "offline" });
  });
});
