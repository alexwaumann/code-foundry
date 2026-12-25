// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseSnoozeEvents } from "./snoozeEvents";

describe("parseSnoozeEvents", () => {
  it("reads thread.snooze-options' JSON, its targets as thread.snooze's flags take them and a plugin's args by name", () => {
    const json = JSON.stringify({
      pullRequests: [{ target: { kind: "pr", repo: "acme/web", number: 812 }, title: "Fix login", conditions: ["checks-done", "merged"] }],
      plugins: [{ target: { kind: "plugin", plugin: "hello", event: "tick" }, title: "Tick", pluginName: "Hello", args: [{ name: "every", value: "10s" }, { name: "a", value: "b" }] }],
      recentPlugins: [{ kind: "plugin", plugin: "hello", event: "tick" }],
    });
    expect(parseSnoozeEvents(json)).toEqual({
      pullRequests: [{ target: "acme/web#812", number: 812, title: "Fix login", conditions: ["checks-done", "merged"] }],
      plugins: [{ target: "hello/tick", title: "Tick", pluginName: "Hello", args: { every: "10s", a: "b" } }],
      recentPlugins: ["hello/tick"],
    });
  });

  it.each([
    ["no result", "", { pullRequests: [], plugins: [], recentPlugins: [] }],
    ["what is left out", "{}", { pullRequests: [], plugins: [], recentPlugins: [] }],
    ["not JSON", "nope", null],
    ["not an object", "[]", null],
  ])("%s", (_name, json, want) => {
    expect(parseSnoozeEvents(json)).toEqual(want);
  });
});
