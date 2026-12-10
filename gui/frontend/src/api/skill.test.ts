import { describe, expect, it } from "vitest";
import { skillCommandName, skillItemKey } from "./skill";

describe("skill keys", () => {
  it.each([
    ["plugin", "enterprise-data", "ai-marketplace", "plugin:enterprise-data@ai-marketplace", "enterprise-data@ai-marketplace"],
    ["plugin", "orphan", "", "plugin:orphan", "orphan"],
    ["skill", "pr-review", "ai-marketplace", "skill:pr-review", "pr-review"],
    ["skill", "mine", "", "skill:mine", "mine"],
  ] as const)("%s %s from %s", (kind, name, registry, key, arg) => {
    expect(skillItemKey(kind, name, registry)).toBe(key);
    expect(skillCommandName(kind, name, registry)).toBe(arg);
  });
});
