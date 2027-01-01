import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SettingsSnapshotView } from "@/api/settings";
import { activeTheme, effectiveScheme, themeSlots } from "@/lib/theme";
import { answerConfirm, useConfirmStore } from "./confirm";
import { applySettingsSnapshot, densityOf, saveSettings, threadWidthOf, useSettingsStore, zoomUi } from "./settings";
import { useUiStore } from "./ui";

const invokeCommand = vi.hoisted(() => vi.fn());
const needsConfirm = vi.hoisted(() => new Error("needs confirmation"));
vi.mock("@/api/command", async (orig) => ({
  ...(await orig<typeof import("@/api/command")>()),
  invokeCommand,
  confirmationOf: (err: unknown) => (err === needsConfirm ? { command: "thread.remove", title: "Remove Thread", message: "Remove thread s1?" } : null),
}));
const { runCommand } = await import("./commands");
const updateSettings = vi.hoisted(() => vi.fn());
vi.mock("@/api/settings", async (orig) => ({ ...(await orig<typeof import("@/api/settings")>()), updateSettings }));

function snap(values: Record<string, string>, revision = 1): SettingsSnapshotView {
  return { values, path: "/h/settings.toml", revision, loadError: "", issues: [], restartPending: [] };
}

describe("applySettingsSnapshot", () => {
  beforeEach(() => {
    useSettingsStore.setState({ snapshot: null });
    useUiStore.setState({ fontSize: 13, zoom: 100 });
  });

  it("applies theme, font size and density", () => {
    applySettingsSnapshot(snap({ "appearance.theme": "light", "appearance.font_size": "16", "appearance.density": "comfortable" }));
    expect(effectiveScheme()).toBe("light");
    expect(useUiStore.getState().fontSize).toBe(16);
    expect(document.documentElement.dataset.density).toBe("comfortable");
    applySettingsSnapshot(snap({ "appearance.theme": "dark", "appearance.font_size": "16", "appearance.density": "compact" }, 2));
    expect(effectiveScheme()).toBe("dark");
    expect(document.documentElement.dataset.density).toBe("compact");
  });

  it("applies the theme slots, and keeps a slot the snapshot lacks", () => {
    applySettingsSnapshot(snap({ "appearance.theme": "dark", "appearance.theme_dark": "dracula", "appearance.theme_light": "rose-pine-dawn" }));
    expect(themeSlots()).toEqual({ dark: "dracula", light: "rose-pine-dawn" });
    expect(activeTheme().id).toBe("dracula");
    applySettingsSnapshot(snap({ "appearance.theme": "light", "appearance.theme_dark": "nord" }, 2));
    expect(themeSlots()).toEqual({ dark: "nord", light: "rose-pine-dawn" });
    expect(activeTheme().id).toBe("rose-pine-dawn");
    applySettingsSnapshot(snap({ "appearance.theme": "dark", "appearance.theme_dark": "catppuccin-mocha", "appearance.theme_light": "catppuccin-latte" }, 3));
    expect(activeTheme().id).toBe("catppuccin-mocha");
  });

  it.each([
    ["compact", "compact"],
    ["comfortable", "comfortable"],
    [undefined, "comfortable"],
    ["", "comfortable"],
  ])("density %s sets data-density=%s", (value, want) => {
    applySettingsSnapshot(snap(value === undefined ? {} : { "appearance.density": value }));
    expect(document.documentElement.dataset.density).toBe(want);
    expect(densityOf(value)).toBe(want);
  });

  it.each([
    ["compact", "compact"],
    ["comfortable", "comfortable"],
    ["full", "full"],
    [undefined, "comfortable"],
    ["wide", "comfortable"],
  ])("thread_width %s sets data-thread-width=%s", (value, want) => {
    applySettingsSnapshot(snap(value === undefined ? {} : { "appearance.thread_width": value }));
    expect(document.documentElement.dataset.threadWidth).toBe(want);
    expect(threadWidthOf(value)).toBe(want);
  });

  it("moves the font size only when the setting changes", () => {
    applySettingsSnapshot(snap({ "appearance.font_size": "14" }));
    useUiStore.getState().setFontSize(18); // a zoom not saved yet
    applySettingsSnapshot(snap({ "appearance.font_size": "14", "appearance.theme": "dark" }, 2));
    expect(useUiStore.getState().fontSize).toBe(18);
    applySettingsSnapshot(snap({ "appearance.font_size": "20" }, 3));
    expect(useUiStore.getState().fontSize).toBe(20);
  });

  it("moves the zoom only when the setting changes", () => {
    applySettingsSnapshot(snap({ "appearance.zoom": "125" }));
    expect(useUiStore.getState().zoom).toBe(125);
    useUiStore.getState().setZoom(150); // a zoom not saved yet
    applySettingsSnapshot(snap({ "appearance.zoom": "125", "appearance.theme": "dark" }, 2));
    expect(useUiStore.getState().zoom).toBe(150);
    applySettingsSnapshot(snap({ "appearance.zoom": "90" }, 3));
    expect(useUiStore.getState().zoom).toBe(90);
  });
});

describe("zoomUi", () => {
  beforeEach(() => {
    useSettingsStore.setState({ snapshot: null });
    useUiStore.setState({ zoom: 100 });
  });

  it("steps the browser zoom ladder and resets to 100", () => {
    zoomUi(1);
    expect(useUiStore.getState().zoom).toBe(110);
    zoomUi(1);
    expect(useUiStore.getState().zoom).toBe(125);
    zoomUi(-1);
    zoomUi(-1);
    zoomUi(-1);
    expect(useUiStore.getState().zoom).toBe(90);
    zoomUi(-1);
    expect(useUiStore.getState().zoom).toBe(90);
    zoomUi(null);
    expect(useUiStore.getState().zoom).toBe(100);
  });

  it("keeps a zoom pressed while an earlier one is saved: that save's snapshot is older", async () => {
    vi.useFakeTimers();
    try {
      applySettingsSnapshot(snap({ "appearance.zoom": "100" }));
      const saves: { values: Record<string, string>; done: (s: SettingsSnapshotView) => void }[] = [];
      updateSettings.mockImplementation((values: Record<string, string>) => new Promise((done) => saves.push({ values, done })));
      zoomUi(1);
      await vi.advanceTimersByTimeAsync(400);
      expect(saves.map((x) => x.values)).toEqual([{ "appearance.zoom": "110" }]);
      // Reset while 110 is being saved; then its snapshot comes back, on the stream and as the answer.
      zoomUi(null);
      applySettingsSnapshot(snap({ "appearance.zoom": "110" }, 2));
      saves[0]?.done(snap({ "appearance.zoom": "110" }, 2));
      await vi.advanceTimersByTimeAsync(0);
      expect(useUiStore.getState().zoom).toBe(100);
      await vi.advanceTimersByTimeAsync(400);
      expect(saves.map((x) => x.values)).toEqual([{ "appearance.zoom": "110" }, { "appearance.zoom": "" }]);
      saves[1]?.done(snap({ "appearance.zoom": "100" }, 3));
      await vi.advanceTimersByTimeAsync(0);
      expect(useUiStore.getState().zoom).toBe(100);
      // Saved: a change to the file moves it again.
      applySettingsSnapshot(snap({ "appearance.zoom": "125" }, 4));
      expect(useUiStore.getState().zoom).toBe(125);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops at the ends of the ladder", () => {
    for (let i = 0; i < 20; i++) zoomUi(1);
    expect(useUiStore.getState().zoom).toBe(200);
    for (let i = 0; i < 20; i++) zoomUi(-1);
    expect(useUiStore.getState().zoom).toBe(90);
  });
});

describe("runCommand confirmation", () => {
  beforeEach(() => {
    invokeCommand.mockReset();
  });

  it.each([
    [true, 2],
    [false, 1],
  ])("confirm=%s invokes %i time(s)", async (yes, calls) => {
    invokeCommand.mockRejectedValueOnce(needsConfirm).mockResolvedValue({ message: "", resultJson: "" });
    const ctx = { activeTerminalId: "", activeThreadId: "s1", activeProjectId: "", activeWorktreePath: "", activeView: "thread", activeWorkspaceId: "" };
    const done = runCommand("thread.remove", {}, ctx);
    await vi.waitFor(() => {
      expect(useConfirmStore.getState().pending?.options.text).toBe("Remove thread s1?");
    });
    answerConfirm(yes);
    expect(await done).toBe(yes);
    expect(invokeCommand).toHaveBeenCalledTimes(calls);
    if (yes) expect(invokeCommand).toHaveBeenLastCalledWith("thread.remove", ctx, {}, undefined, { confirmed: true });
  });
});

describe("saveSettings", () => {
  beforeEach(() => {
    useSettingsStore.setState({ snapshot: null, schema: null });
    updateSettings.mockReset();
  });

  it("is done once the events show the change, while the answer still waits for what follows from it", async () => {
    applySettingsSnapshot(snap({ "ember.enabled": "false" }));
    updateSettings.mockImplementation(() => new Promise(() => undefined)); // Ember's thread is still starting
    const saved = saveSettings({ "ember.enabled": "true" });
    applySettingsSnapshot(snap({ "ember.enabled": "true" }, 2));
    expect(await saved).toEqual({ ok: true });
  });

  it("shows the answer's values before the events bring them", async () => {
    applySettingsSnapshot(snap({ "appearance.theme": "dark" }));
    updateSettings.mockResolvedValue({ values: { "appearance.theme": "light" }, restartPending: [] });
    expect(await saveSettings({ "appearance.theme": "light" })).toEqual({ ok: true });
    expect(useSettingsStore.getState().snapshot?.values["appearance.theme"]).toBe("light");
  });

  it("gives a list's key as one, from the schema", async () => {
    useSettingsStore.setState({ schema: { groups: [], pages: [], fields: [{ key: "files.include_ignored", type: "list" } as never] } });
    updateSettings.mockResolvedValue({ values: {}, restartPending: [] });
    await saveSettings({ "files.include_ignored": '[".env"]' });
    expect(updateSettings).toHaveBeenCalledWith({ "files.include_ignored": '[".env"]' }, new Set(["files.include_ignored"]));
  });
});
