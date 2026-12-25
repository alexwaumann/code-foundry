import { describe, expect, it } from "vitest";
import type { UpdateStateView, UpdateStatusView } from "@/api/update";
import { compareVersions, daemonTooOld, displayVersion, olderStable, OLDEST_DAEMON, updateBadge, updateView, versionMismatch } from "./update";

describe("displayVersion", () => {
  it.each([
    ["v0.15.0-tip.3", "v0.15.0 (tip 3)"],
    ["v0.14.42-tip.1", "v0.14.42 (tip 1)"],
    ["v1.0.0-tip.12", "v1.0.0 (tip 12)"],
    ["0.15.0-tip.3", "0.15.0 (tip 3)"],
    ["v0.15.0", "v0.15.0"],
    ["v1.0.0-rc.1", "v1.0.0-rc.1"],
    ["v0.15.0-tip", "v0.15.0-tip"],
    ["v0.15.0-tip.3.1", "v0.15.0-tip.3.1"],
    ["dev", "dev"],
    ["", ""],
  ])("%s", (v, want) => {
    expect(displayVersion(v)).toBe(want);
  });
});

describe("olderStable", () => {
  it.each<[string, Partial<UpdateStatusView>, boolean]>([
    ["tip build on stable, stable behind", { channel: "stable", currentVersion: "v0.15.0-tip.2", latestVersion: "v0.14.41" }, true],
    ["tip build on stable, promotion landed", { channel: "stable", currentVersion: "v0.15.0-tip.2", latestVersion: "v0.15.0" }, false],
    ["stable build up to date", { channel: "stable", currentVersion: "v0.14.41", latestVersion: "v0.14.41" }, false],
    ["tip channel never says so", { channel: "tip", currentVersion: "v0.15.0-tip.2", latestVersion: "v0.14.41" }, false],
    ["not checked since the switch", { channel: "stable", currentVersion: "v0.15.0-tip.2", latestVersion: "" }, false],
    ["dev build", { channel: "stable", currentVersion: "dev", latestVersion: "v0.14.41" }, false],
  ])("%s", (_name, over, want) => {
    expect(olderStable(status("idle", over))).toBe(want);
  });
});

function status(state: UpdateStateView, over: Partial<UpdateStatusView> = {}): UpdateStatusView {
  return {
    state,
    currentVersion: "v0.1.0",
    enabled: true,
    disabledReason: "",
    releaseRepo: "o/n",
    channel: "stable",
    checking: false,
    lastCheckedAt: null,
    lastCheckError: "",
    latestVersion: "",
    targetVersion: state === "idle" ? "" : "v0.2.0",
    notesUrl: "",
    progress: "",
    failureReason: "",
    ...over,
  };
}

describe("compareVersions", () => {
  it.each([
    ["v0.1.0", "v0.1.0", 0],
    ["v0.2.0", "v0.1.9", 1],
    ["v0.10.0", "v0.9.0", 1],
    ["v1.0.0-rc.1", "v1.0.0", -1],
    ["v1.0.0-rc.10", "v1.0.0-rc.9", 1],
    ["v1.0.0-alpha", "v1.0.0-1", 1],
    ["0.1.0", "v0.1.0", 0],
    ["dev", "v0.1.0", null],
  ])("%s vs %s", (a, b, want) => {
    expect(compareVersions(a, b)).toBe(want);
  });
});

describe("versionMismatch", () => {
  it.each<[string, UpdateStatusView, string | null, string | null]>([
    ["browser (no GUI version)", status("installed"), null, null],
    ["idle, same", status("idle"), "v0.1.0", null],
    ["idle, GUI newer", status("idle"), "v0.2.0", "v0.2.0"],
    ["idle, daemon newer", status("idle", { currentVersion: "v0.2.0" }), "v0.1.0", "v0.2.0"],
    ["idle, dev GUI", status("idle", { currentVersion: "v0.2.0" }), "dev", null],
    ["installed, old GUI", status("installed"), "v0.1.0", null],
    ["installed, GUI on target", status("installed"), "v0.2.0", "v0.2.0"],
    ["restartRequired, GUI on target", status("restartRequired"), "v0.2.0", "v0.2.0"],
    ["available, GUI on target", status("available"), "v0.2.0", null],
    ["downloaded, GUI on target", status("downloaded"), "v0.2.0", null],
    ["downloaded, old GUI", status("downloaded"), "v0.1.0", null],
  ])("%s", (_name, st, gui, want) => {
    expect(versionMismatch(st, gui)?.version ?? null).toBe(want);
  });
});

describe("updateBadge", () => {
  it.each<[string, UpdateStatusView | null, string | null, string | null, string | null]>([
    ["no status", null, "v0.1.0", null, null],
    ["idle", status("idle"), "v0.1.0", null, null],
    ["available", status("available"), "v0.1.0", "v0.2.0 available", "Download"],
    ["downloading", status("downloading"), "v0.1.0", "Downloading v0.2.0…", ""],
    ["downloaded", status("downloaded"), "v0.1.0", "v0.2.0 downloaded", "Restart to apply"],
    ["downloaded, GUI unknown (browser)", status("downloaded"), null, "v0.2.0 downloaded", "Restart to apply"],
    ["failed", status("failed"), "v0.1.0", "Update failed", "Details"],
    ["installed, old GUI", status("installed"), "v0.1.0", "v0.2.0 installed", "Restart to apply"],
    ["installed, GUI unknown (browser)", status("installed"), null, "v0.2.0 installed", "Restart to apply"],
    ["installed, GUI already relaunched", status("installed"), "v0.2.0", "v0.2.0 installed", "Restart to apply"],
    ["restart required", status("restartRequired"), "v0.2.0", "v0.2.0 installed", "Restart to apply"],
    ["partly applied: GUI newer, idle", status("idle"), "v0.2.0", "v0.2.0 installed", "Restart to apply"],
    ["partly applied: daemon restarted first", status("idle", { currentVersion: "v0.2.0" }), "v0.1.0", "v0.2.0 installed", "Restart to apply"],
    ["dev GUI against a release daemon", status("idle", { currentVersion: "v0.2.0" }), "dev", null, null],
    ["dev daemon, disabled", status("idle", { currentVersion: "dev", enabled: false }), "dev", null, null],
    ["tip available", status("available", { targetVersion: "v0.15.0-tip.3", channel: "tip" }), null, "v0.15.0 (tip 3) available", "Download"],
    ["tip downloading", status("downloading", { targetVersion: "v0.15.0-tip.3", channel: "tip" }), null, "Downloading v0.15.0 (tip 3)…", ""],
    ["tip downloaded", status("downloaded", { targetVersion: "v0.15.0-tip.3", channel: "tip" }), null, "v0.15.0 (tip 3) downloaded", "Restart to apply"],
    ["tip installed", status("installed", { targetVersion: "v0.15.0-tip.3", channel: "tip" }), null, "v0.15.0 (tip 3) installed", "Restart to apply"],
    ["tip partly applied", status("idle", { currentVersion: "v0.15.0-tip.2" }), "v0.15.0-tip.3", "v0.15.0 (tip 3) installed", "Restart to apply"],
  ])("%s", (_name, st, gui, label, cta) => {
    const b = updateBadge(st, gui);
    expect(b?.label ?? null).toBe(label);
    expect(b?.cta ?? null).toBe(cta);
  });

  it("kinds", () => {
    expect(updateBadge(status("restartRequired"), null)?.kind).toBe("installed");
    expect(updateBadge(status("idle"), "v0.2.0")?.kind).toBe("installed");
    expect(updateBadge(status("failed"), null)?.kind).toBe("failed");
    expect(updateBadge(status("downloading"), null)?.kind).toBe("downloading");
    // Downloaded is not a mismatch: the GUI on the target cannot happen before the install.
    expect(updateBadge(status("downloaded"), null)?.kind).toBe("downloaded");
    expect(updateBadge(status("downloaded"), "v0.2.0")?.kind).toBe("downloaded");
  });
});

describe("daemonTooOld", () => {
  it.each([
    ["v0.21.5", true],
    ["v0.28.4", true],
    ["v0.29.0", true],
    [OLDEST_DAEMON.replace(/\d+$/, (n) => String(Number(n) - 1)), true],
    [OLDEST_DAEMON, false],
    ["v0.30.0-tip.1000", false],
    ["v0.30.0", false],
    ["v1.0.0", false],
    ["dev", false],
    ["mock", false],
    ["", false],
  ])("%s: %s", (version, want) => {
    expect(daemonTooOld(version)).toBe(want);
  });
});

describe("a daemon that is too old for the window", () => {
  const gui = "v0.30.0";
  // Its updater has its own view of things, and none of it is about this window.
  const states = ["idle", "available", "downloading", "failed", "downloaded", "installed", "restartRequired"] as const;

  it.each(states)("asks for a restart in state %s", (state) => {
    const st = status(state, { currentVersion: "v0.28.0", targetVersion: "v0.29.0" });
    const v = updateView(st, gui, { busy: 0 }, null, true);
    expect(v.variant).toBe("partlyApplied");
    expect(v.primary).toBe("Restart now");
    expect(v.body).toBe("The app is on v0.30.0 but the daemon is still on v0.28.0; they can’t work together until you restart.");
    expect(updateBadge(st, gui, true)).toEqual({ kind: "installed", label: "v0.30.0 installed", cta: "Restart to apply" });
  });

  it("asks even when the daemon's updates are off", () => {
    expect(updateView(status("idle", { enabled: false, currentVersion: "v0.28.0" }), gui, { busy: 0 }, null, true).variant).toBe("partlyApplied");
  });

  it("lists what a restart cuts off, and lets it wait", () => {
    const v = updateView(status("idle", { currentVersion: "v0.28.0" }), gui, { busy: 2 }, null, true);
    expect(v.showBusy).toBe(true);
    expect(v.later).toBe("Wait, I’ll restart later");
  });

  it("shows the restart once it has run", () => {
    expect(updateView(status("idle", { currentVersion: "v0.28.0" }), gui, { busy: 0 }, { install: "" }, true).variant).toBe("restarting");
  });

  it("says the same to a dev window", () => {
    expect(updateView(status("idle", { currentVersion: "v0.28.0" }), "dev", { busy: 0 }, null, true).body).toContain("The app is on dev but the daemon is still on v0.28.0");
  });

  it("is nothing outside Wails", () => {
    expect(updateBadge(status("idle", { currentVersion: "v0.28.0" }), null, true)).toBeNull();
  });
});
