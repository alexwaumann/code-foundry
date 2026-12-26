// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PluginView } from "@/api/plugin";
import type { OverflowItem } from "@/components/projects/OverflowMenu";
import { entryNames, groupedIds, hasUpdate, hostNeedSentence, hostNeedWords, matchesEntry, NOT_AVAILABLE, pluginGroup, pluginMain, pluginMenu, registriesSummary, rowPill, searchedIds, updatablePlugins } from "./model";

function plugin(o: Partial<PluginView> & { name: string }): PluginView {
  return {
    displayName: o.name,
    version: "1.0.0",
    description: "",
    state: "running",
    needsUpdate: null,
    enabled: true,
    dev: false,
    devPath: "",
    dir: "",
    lastError: "",
    issues: [],
    consentedAtMs: null,
    needsConsent: false,
    consentText: "",
    pid: 0,
    startedAtMs: null,
    nextRestartAtMs: null,
    restarts: 0,
    commands: [],
    surfaces: [],
    logPath: "",
    install: null,
    updateAvailable: false,
    updateVersion: "",
    updateRegistry: "",
    heldUpdate: null,
    wakes: [],
    skills: [],
    ...o,
  };
}

const surface = (id: string) => ({ id, title: id.toUpperCase(), icon: "", scope: "thread", when: "", showCommand: `plugin.p.show.${id}`, kind: `plugin.p.${id}` });

describe("the groups", () => {
  it.each([
    ["running", {}, "running"],
    ["starting", { state: "starting" as const }, "running"],
    ["an update", { updateAvailable: true, updateVersion: "2" }, "needs"],
    ["a dev link's update is not one", { updateAvailable: true, dev: true }, "running"],
    ["crashed", { state: "crashed" as const }, "needs"],
    ["failed", { state: "failed" as const }, "needs"],
    ["made for another Code Foundry", { state: "incompatible" as const, needsUpdate: "plugin" as const }, "needs"],
    ["made for another Code Foundry, turned off", { state: "incompatible" as const, needsUpdate: "app" as const, enabled: false }, "needs"],
    ["disabled", { state: "disabled" as const, enabled: false }, "disabled"],
    ["new, never enabled", { state: "disabled" as const, enabled: false, needsConsent: true }, "disabled"],
  ])("%s", (_name, o, want) => {
    expect(pluginGroup(plugin({ name: "x", ...o }), {})).toBe(want);
  });

  it("a row a run finished stays in Needs you", () => {
    expect(pluginGroup(plugin({ name: "x" }), { x: "2.0.0" })).toBe("needs");
  });

  it("groupedIds orders the groups and leaves empty ones out", () => {
    expect(groupedIds([plugin({ name: "a" }), plugin({ name: "b", state: "crashed" }), plugin({ name: "c", state: "disabled", enabled: false })], {})).toEqual(["#needs", "b", "#running", "a", "#disabled", "c"]);
    expect(groupedIds([plugin({ name: "a" })], {})).toEqual(["#running", "a"]);
  });
});

describe("the search", () => {
  const list = [plugin({ name: "linear-sync", displayName: "Linear Sync" }), plugin({ name: "x", displayName: "Other", description: "mirrors linear issues" }), plugin({ name: "z", displayName: "Zed" })];
  const entry = (name: string, o: { displayName?: string; description?: string; repo?: string } = {}) => ({ name, displayName: name, description: "", repo: "", ...o });

  it("matches a plugin by name, display name or description, and one an entry found", () => {
    expect(searchedIds(list, [], ["linear"])).toEqual(["#installed", "linear-sync", "x"]);
    expect(searchedIds(list, ["z"], ["acme/repo"])).toEqual(["#installed", "z"]);
    expect(searchedIds(list, [], ["nope"])).toEqual([]);
  });

  it("matches an entry by name, description or repository, leaving out what is shown above", () => {
    expect(matchesEntry(entry("a", { repo: "acme/board" }), ["board"])).toBe(true);
    expect(entryNames([entry("linear-sync"), entry("linear-board")], ["linear"], new Set(["linear-sync"]))).toEqual(["linear-board"]);
    expect(entryNames([entry("a"), entry("b")], [], new Set())).toEqual(["a", "b"]);
  });
});

describe("a row", () => {
  it.each([
    ["running says nothing", { state: "running" as const }, null],
    ["disabled says nothing", { state: "disabled" as const, enabled: false }, null],
    ["crashed", { state: "crashed" as const }, "Crashed"],
    ["failed", { state: "failed" as const }, "Failed"],
    ["starting", { state: "starting" as const }, "Starting"],
    ["made for an older Code Foundry", { state: "incompatible" as const, needsUpdate: "plugin" as const }, "Needs an update"],
    ["made for a newer Code Foundry", { state: "incompatible" as const, needsUpdate: "app" as const }, "Needs a newer Code Foundry"],
  ])("pill: %s", (_name, o, want) => {
    expect(rowPill(plugin({ name: "x", ...o }))?.label ?? null).toBe(want);
  });

  const offered = { updateAvailable: true, updateVersion: "2.0.0" };
  const held = { version: "1.4.0", minHostVersion: "0.31.0", hostVersion: "0.29.2" };
  it.each([
    ["nothing", {}, null, null, undefined, null],
    ["an update", offered, null, null, undefined, { kind: "update", version: "2.0.0", retry: false }],
    ["an update that failed", offered, null, { action: "update", message: "no" }, undefined, { kind: "update", version: "2.0.0", retry: true }],
    ["another action's failure", offered, null, { action: "restart", message: "no" }, undefined, { kind: "update", version: "2.0.0", retry: false }],
    ["updating", offered, "update", null, undefined, { kind: "updating" }],
    ["finished", {}, null, null, "2.0.0", { kind: "updated", version: "2.0.0" }],
    ["restarting", {}, "restart", null, undefined, { kind: "working", words: "Restarting…" }],
    ["uninstalling", offered, "uninstall", null, undefined, { kind: "working", words: "Uninstalling…" }],
    ["a flip shows on the switch alone", {}, "disable", null, undefined, null],
    ["a held update", { heldUpdate: held }, null, null, undefined, { kind: "held", version: "1.4.0", minHostVersion: "0.31.0" }],
    ["a held update on a dev link", { heldUpdate: held, dev: true }, null, null, undefined, null],
    ["a held update while restarting", { heldUpdate: held }, "restart", null, undefined, { kind: "working", words: "Restarting…" }],
    ["a held update after Update all finished", { heldUpdate: held }, null, null, "1.3.0", { kind: "updated", version: "1.3.0" }],
  ] as const)("main: %s", (_name, o, busy, failure, updated, want) => {
    expect(pluginMain(plugin({ name: "x", ...o }), busy, failure, updated)).toEqual(want);
  });

  it("a held update says what it needs and what this is", () => {
    expect(hostNeedSentence(held)).toBe("Version 1.4.0 needs Code Foundry 0.31.0 or newer. You have 0.29.2.");
    expect(hostNeedWords("1.4.0", "0.31.0")).toBe("1.4.0 needs Code Foundry 0.31.0");
    // Made for a newer Code Foundry, its author naming no release.
    expect(hostNeedSentence({ ...held, minHostVersion: "" })).toBe("Version 1.4.0 was made for a newer Code Foundry. You have 0.29.2.");
    expect(hostNeedWords("", "")).toBe("Needs a newer Code Foundry");
    // It is no update: not in Needs you, not in Update all.
    const p = plugin({ name: "x", heldUpdate: held });
    expect(hasUpdate(p)).toBe(false);
    expect(updatablePlugins([p])).toEqual([]);
    expect(pluginGroup(p, {})).toBe("running");
  });

  it("updatablePlugins and hasUpdate leave a dev link out", () => {
    const list = [plugin({ name: "a", updateAvailable: true }), plugin({ name: "b", updateAvailable: true, dev: true }), plugin({ name: "c" })];
    expect(updatablePlugins(list).map((p) => p.name)).toEqual(["a"]);
    expect(hasUpdate(list[1] as PluginView)).toBe(false);
  });
});

describe("the row's menu", () => {
  const noop = () => undefined;
  const menu = (p: PluginView, o: { available?: string[]; busy?: boolean } = {}): OverflowItem[] =>
    pluginMenu(p, { available: new Set(o.available ?? []), busy: o.busy ?? false, onSurface: noop, onRestart: noop, onLogs: noop, onSecrets: noop, onCopy: noop, onUninstall: noop });
  const labels = (items: readonly OverflowItem[]) => items.map((i) => (i === "separator" ? "---" : i.label));

  it.each([
    ["a running plugin", plugin({ name: "p" }), ["Restart", "Logs", "Secrets", "---", "Uninstall"]],
    ["a disabled one", plugin({ name: "p", enabled: false, surfaces: [surface("a")] }), ["Logs", "Secrets", "---", "Uninstall"]],
    ["with surfaces", plugin({ name: "p", surfaces: [surface("a"), surface("b")] }), ["Open A", "Open B", "Restart", "Logs", "Secrets", "---", "Uninstall"]],
    ["a dev plugin", plugin({ name: "p", dev: true }), ["Restart", "Logs", "Secrets", "---", "Uninstall"]],
    ["one made for another Code Foundry", plugin({ name: "p", state: "incompatible", needsUpdate: "plugin", surfaces: [surface("a")] }), ["Logs", "Secrets", "---", "Uninstall"]],
    ["a view's built-in, which stays", plugin({ name: "p", builtIn: true, install: { kind: "bundled", source: "Code Foundry", version: "1.0.0", sha256: "", installedAtMs: null } }), ["Restart", "Create editable copy…", "Logs", "Secrets"]],
    // The built-in surface has no show command: the app's command for its view opens it.
    ["a built-in's other surface", plugin({ name: "p", builtIn: true, surfaces: [{ ...surface("a"), showCommand: "", builtInFor: "prs" }, surface("b")] }), ["Open B", "Restart", "Logs", "Secrets"]],
  ])("%s", (_name, p, want) => {
    expect(labels(menu(p))).toEqual(want);
  });

  it("a surface unavailable for the selection says so", () => {
    const p = plugin({ name: "p", surfaces: [surface("a"), surface("b")] });
    const items = menu(p, { available: ["plugin.p.show.a"] });
    expect(items[0]).toMatchObject({ disabled: false });
    expect(items[1]).toMatchObject({ disabled: true, hint: NOT_AVAILABLE });
  });

  it("a busy row starts nothing more; Logs still opens", () => {
    const disabled = menu(plugin({ name: "p", dev: true }), { busy: true }).flatMap((i) => (i !== "separator" && i.disabled ? [i.label] : []));
    expect(disabled).toEqual(["Restart", "Uninstall"]);
  });
});

describe("the page menu", () => {
  it("registriesSummary names one and counts several", () => {
    expect(registriesSummary([{ url: "https://github.com/o/reg", plugins: 18 }])).toBe("o/reg · 18 plugins");
    expect(registriesSummary([{ url: "https://a.dev/index.json", plugins: 1 }, { url: "https://b.dev/i.json", plugins: 0 }])).toBe("2 registries · 1 plugin");
    expect(registriesSummary([])).toBe("None configured");
    expect(registriesSummary(undefined)).toBe("None configured");
  });
});
