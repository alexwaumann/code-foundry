import { create } from "@bufbuild/protobuf";
import { Code, ConnectError } from "@connectrpc/connect";
import { describe, expect, it } from "vitest";
import { ConfirmationRequiredSchema } from "@/gen/codefoundry/v1/command_pb";
import { SettingFieldSchema, SettingType } from "@/gen/codefoundry/v1/settings_pb";
import { confirmationOf, confirmButtonLabel } from "./command";
import { toSettingFieldView } from "./settings";

describe("settings mapping", () => {
  it.each([
    ["labels parallel to the values", ["opus", "claude-opus-4-8"], ["Opus", "Opus 4.8"], ["Opus", "Opus 4.8"]],
    ["no labels", ["dark", "light"], [], []],
    ["labels that do not line up are dropped", ["a", "b"], ["A"], []],
  ])("maps enum labels: %s", (_, enumValues, enumLabels, want) => {
    const f = create(SettingFieldSchema, { key: "k", type: SettingType.ENUM, enumValues, enumLabels });
    expect(toSettingFieldView(f).enumLabels).toEqual(want);
  });
});

describe("confirmationOf", () => {
  it("reads the ConfirmationRequired detail", () => {
    const err = new ConnectError("Remove thread s1?", Code.FailedPrecondition, undefined, [
      { desc: ConfirmationRequiredSchema, value: { command: "thread.remove", title: "Remove Thread", message: "Remove thread s1?" } },
    ]);
    expect(confirmationOf(err)).toEqual({ command: "thread.remove", title: "Remove Thread", message: "Remove thread s1?" });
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
