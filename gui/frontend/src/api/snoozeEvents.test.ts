// @vitest-environment node
import { describe, expect, it } from "vitest";
import { parseSnoozeEvents } from "./snoozeEvents";

describe("parseSnoozeEvents", () => {
  it("reads thread.snooze.events' JSON, a plugin's args as name and value pairs", () => {
    const json = JSON.stringify({
      pullRequests: [{ target: "acme/web#812", number: 812, title: "Fix login", conditions: ["checks-done", "merged"] }],
      plugins: [{ target: "hello/tick", title: "Tick", pluginName: "Hello", args: [{ name: "every", value: "10s" }, { name: "a", value: "b" }] }],
      recentPlugins: ["hello/tick"],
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
