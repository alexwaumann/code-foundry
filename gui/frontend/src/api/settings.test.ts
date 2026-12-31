import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it, vi } from "vitest";
import { ConfirmationRequiredSchema } from "@/gen/codefoundry/v1/command_pb";
import type { Setting } from "@/pagelib/operations";
import { confirmationOf, confirmButtonLabel } from "./command";
import { settingText, toSettingFieldView, updateSettings } from "./settings";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("./command", async (orig) => ({ ...(await orig<typeof import("./command")>()), invokeCommand: invoke }));

describe("settings mapping", () => {
  const setting = (s: Partial<Setting>): Setting => ({ key: "k", title: "", group: "g", type: "enum", defaultValue: "", options: [], page: "p", section: "s", replaced: [], ...s });

  it.each([
    ["labels parallel to the values", [{ value: "opus", label: "Opus" }, { value: "claude-opus-4-8", label: "Opus 4.8" }], ["Opus", "Opus 4.8"]],
    ["no labels", [{ value: "dark" }, { value: "light" }], []],
  ])("maps enum labels: %s", (_, options, want) => {
    expect(toSettingFieldView(setting({ options })).enumLabels).toEqual(want);
  });

  it("keeps a value as the text it travels as", () => {
    expect([settingText(3), settingText(true), settingText(["a", "b,c"]), settingText(""), settingText(undefined)]).toEqual(["3", "true", '["a","b,c"]', "", ""]);
  });

  it("gives a switch's own value as none, and another's as its text", () => {
    expect(toSettingFieldView(setting({ dependsOn: "x", dependsOnValue: true })).dependsOnValue).toBe("");
    expect(toSettingFieldView(setting({ dependsOn: "x", dependsOnValue: "tip" })).dependsOnValue).toBe("tip");
  });

  it("maps retired values to their replacements, and the title to the key without one", () => {
    const v = toSettingFieldView(setting({ replaced: [{ value: "old", replacement: "new" }] }));
    expect(v.enumReplaced).toEqual({ old: "new" });
    expect(v.title).toBe("k");
  });
});

describe("updateSettings", () => {
  const calls = () => invoke.mock.calls.map((c: unknown[]) => [c[0], c[2]]);

  it("resets the keys without a value, and sets a list with an item on each line by itself", async () => {
    invoke.mockReset();
    invoke.mockResolvedValue({ message: "", resultJson: JSON.stringify({ items: [{ key: "a", value: ["x", "y"] }, { key: "b", value: 2 }, { key: "s", hidden: true, set: true }], restartPending: ["b"] }) });
    const out = await updateSettings({ r: "", a: '["x","y"]', b: "2", s: "token" }, new Set(["a"]));
    expect(calls()).toEqual([
      ["settings.reset", { key: "r" }],
      ["settings.set", { key: "a", value: "x\ny" }],
      ["settings.set", { key: "b", value: "2" }],
      ["settings.set", { key: "s", value: "token" }],
    ]);
    expect(out.values).toEqual({ a: '["x","y"]', b: "2" });
    expect(out.restartPending).toEqual(["b"]);
  });

  it("sets several keys as one change", async () => {
    invoke.mockReset();
    invoke.mockResolvedValue({ message: "", resultJson: JSON.stringify({ items: [], restartPending: [] }) });
    await updateSettings({ "appearance.backdrop": "custom", "appearance.backdrop_file": "b.png" });
    expect(calls()).toEqual([["settings.set", { key: "appearance.backdrop\nappearance.backdrop_file", value: "custom\nb.png" }]]);
  });
});

describe("confirmationOf", () => {
  it("reads the ConfirmationRequired detail", () => {
    const err = new ConnectError("Remove thread s1?", Code.FailedPrecondition, undefined, [
      { desc: ConfirmationRequiredSchema, value: { command: "thread.remove", title: "Remove Thread", message: "Remove thread s1?" } },
    ]);
    expect(confirmationOf(err)).toEqual({ command: "thread.remove", title: "Remove Thread", message: "Remove thread s1?" });
    const detailed = new ConnectError("Remove “Fix”?", Code.FailedPrecondition, undefined, [
      { desc: ConfirmationRequiredSchema, value: { command: "thread.remove", title: "Remove Thread", message: "Remove “Fix”?", detail: "It is deleted." } },
    ]);
    expect(confirmationOf(detailed)).toEqual({ command: "thread.remove", title: "Remove Thread", message: "Remove “Fix”?", detail: "It is deleted." });
    expect(confirmationOf(new ConnectError("nope", Code.FailedPrecondition))).toBeNull();
    expect(confirmationOf(new Error("x"))).toBeNull();
  });

  it("reads the command's button words", () => {
    const err = new ConnectError("Forget every remembered preference?", Code.FailedPrecondition, undefined, [
      { desc: ConfirmationRequiredSchema, value: { command: "memory.remove", title: "Memory: Forget All Preferences", message: "Forget?", confirmLabel: "Forget all" } },
    ]);
    expect(confirmationOf(err)?.confirmLabel).toBe("Forget all");
  });
});

describe("confirmButtonLabel", () => {
  it.each([
    ["the command's own words", "Memory: Forget All Preferences", "Forget all", "Forget all"],
    ["the title without its category", "Ember: Cancel Task", undefined, "Cancel Task"],
    ["a title without a category", "Remove Worktree", undefined, "Remove Worktree"],
    ["a title ending in the separator", "Odd: ", undefined, "Odd: "],
  ])("%s", (_name, title, label, want) => {
    expect(confirmButtonLabel(title, label)).toBe(want);
  });
});
