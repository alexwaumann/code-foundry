import { describe, expect, it } from "vitest";
import type { SettingFieldView } from "@/api/settings";
import { validateKeybinding, validateSetting } from "./validate";

function field(over: Partial<SettingFieldView>): SettingFieldView {
  return { key: "g.k", title: "K", description: "", group: "g", type: "string", enumValues: [], enumLabels: [], enumDescriptions: [], enumExamples: [], defaultValue: "", restartRequired: false, min: 0, max: 0, placeholder: "", page: "", section: "", unit: "", dependsOn: "", dependsOnValue: "", row: "", ...over };
}

describe("validateSetting", () => {
  it.each([
    ["empty resets", field({ type: "int", min: 1, max: 5 }), "", { ok: true, value: "" }],
    ["int in range", field({ type: "int", min: 9, max: 28 }), " 14 ", { ok: true, value: "14" }],
    ["int too big", field({ type: "int", min: 9, max: 28 }), "99", { ok: false, error: "Enter a number from 9 to 28." }],
    ["int not a number", field({ type: "int", min: 9, max: 28 }), "13.5", { ok: false, error: "Enter a whole number." }],
    ["enum", field({ type: "enum", enumValues: ["", "opus"] }), "opus", { ok: true, value: "opus" }],
    ["enum unknown", field({ type: "enum", enumValues: ["dark", "light"] }), "blue", { ok: false, error: "Choose one of dark, light." }],
    ["bool", field({ type: "bool" }), "false", { ok: true, value: "false" }],
    ["path absolute", field({ type: "path" }), "/opt/bin/claude", { ok: true, value: "/opt/bin/claude" }],
    ["path tilde", field({ type: "path" }), "~/wt/{project}", { ok: true, value: "~/wt/{project}" }],
    ["path relative", field({ type: "path" }), "bin/claude", { ok: false, error: "Enter an absolute path (or ~/…)." }],
    ["string verbatim", field({}), "  Iosevka ", { ok: true, value: "  Iosevka " }],
    ["list as its editor encodes it", field({ type: "list" }), '["a","b"]', { ok: true, value: '["a","b"]' }],
  ])("%s", (_name, f, raw, want) => {
    expect(validateSetting(f, raw)).toEqual(want);
  });
});

describe("validateKeybinding", () => {
  it.each([
    ["normalizes", "Shift+Cmd+N", { ok: true, value: "cmd+shift+n" }],
    ["none unbinds", "NONE", { ok: true, value: "none" }],
    ["function key alone", "f5", { ok: true, value: "f5" }],
    ["view action is reserved", "cmd+k", { ok: false, error: "cmd+k is reserved by the app" }],
    ["jump is reserved", "cmd+3", { ok: false, error: "cmd+3 is reserved by the app" }],
    ["editing chord is reserved", "cmd+c", { ok: false, error: "cmd+c is reserved by the app" }],
    ["tab.close's chord is bindable", "cmd+w", { ok: true, value: "cmd+w" }],
    ["a space's chord is reserved", "ctrl+cmd+4", { ok: false, error: "cmd+ctrl+4 is reserved by the app" }],
    ["the pull request copy chord is reserved", "shift+cmd+c", { ok: false, error: "cmd+shift+c is reserved by the app" }],
    ["the retired split panel's other-group chord is bindable", "alt+cmd+\\", { ok: true, value: "cmd+alt+\\" }],
    ["the retired panel split chord is bindable", "cmd+\\", { ok: true, value: "cmd+\\" }],
    ["view.back's chord is bindable", "cmd+[", { ok: true, value: "cmd+[" }],
    ["view.forward's chord is bindable", "cmd+]", { ok: true, value: "cmd+]" }],
    ["tab.focus previous's chord is bindable", "Shift+Cmd+[", { ok: true, value: "cmd+shift+[" }],
    ["tab.focus next's chord is bindable", "cmd+shift+]", { ok: true, value: "cmd+shift+]" }],
    ["minimize is reserved", "cmd+m", { ok: false, error: "cmd+m is reserved by the app" }],
    ["bare letter", "x", { ok: false, error: "x needs cmd, ctrl, or alt (a bare key would steal typing)" }],
    ["shift letter", "shift+x", { ok: false, error: "shift+x needs cmd, ctrl, or alt (a bare key would steal typing)" }],
    ["unknown key", "cmd+π", { ok: false, error: "cmd+π is not a shortcut this app can match" }],
  ])("%s", (_name, raw, want) => {
    expect(validateKeybinding(raw)).toEqual(want);
  });
});
