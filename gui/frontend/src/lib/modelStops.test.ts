import { describe, expect, it } from "vitest";
import { modelStops, stopFamily, stopWord } from "./modelStops";

const c = (value: string, label: string) => ({ value, label });

describe("modelStops", () => {
  it.each([
    ["the registry's order (largest first)", [c("claude-opus-5-5[1m]", "Opus 5.5"), c("claude-sonnet-5-5[1m]", "Sonnet 5.5"), c("claude-haiku-5-5[1m]", "Haiku 5.5")], ["Haiku 5.5", "Sonnet 5.5", "Opus 5.5"]],
    [
      "an older model of a family before the newer, whatever its id's shape",
      [c("claude-opus-5-5[1m]", "Opus 5.5"), c("claude-haiku-5-5[1m]", "Haiku 5.5"), c("claude-4.5-haiku[1m]", "Haiku 4.5"), c("claude-sonnet-5-5[1m]", "Sonnet 5.5")],
      ["Haiku 4.5", "Haiku 5.5", "Sonnet 5.5", "Opus 5.5"],
    ],
    ["fable after opus; an unknown family last, in its registry order", [c("mystery-2", "Mystery 2"), c("claude-fable-5-2", "Fable 5.2"), c("mystery-1", "Mystery 1"), c("claude-opus-4-8", "Opus 4.8")], ["Opus 4.8", "Fable 5.2", "Mystery 2", "Mystery 1"]],
    ["one model", [c("claude-sonnet-5-5[1m]", "Sonnet 5.5")], ["Sonnet 5.5"]],
    ["none", [], []],
  ])("%s", (_, choices, want) => {
    expect(modelStops(choices).map((x) => x.label)).toEqual(want);
  });
});

describe("stopWord", () => {
  it.each([
    [c("claude-haiku-5-5[1m]", "Haiku 5.5"), "haiku", "Fast"],
    [c("claude-4.5-haiku[1m]", "Haiku 4.5"), "haiku", "Fast"],
    [c("claude-sonnet-5-5[1m]", "Sonnet 5.5"), "sonnet", "Balanced"],
    [c("claude-opus-5-5[1m]", "Opus 5.5"), "opus", "Smartest"],
    // A family without a word, and one the app does not know: no word.
    [c("claude-fable-5-2", "Fable 5.2"), "fable", ""],
    [c("some-model", "Some model"), undefined, ""],
    // The label names the family when the id does not.
    [c("custom-id", "Opus (custom)"), "opus", "Smartest"],
  ])("%o is %s: %j", (choice, family, word) => {
    expect(stopFamily(choice)).toBe(family);
    expect(stopWord(choice)).toBe(word);
  });
});
