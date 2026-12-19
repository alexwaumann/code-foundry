import { describe, expect, it } from "vitest";
import { parsePluginMenu, pluginMenuArgs, pluginMenuKey } from "./pluginMenu";

describe("pluginMenuArgs", () => {
  it.each([
    [{ kind: "thread", id: "s-1" } as const, { thread: "s-1" }],
    [{ kind: "pr", ref: "octo/repo#12" } as const, { repo: "octo/repo", number: "12" }],
  ])("%o → %o", (t, want) => {
    expect(pluginMenuArgs(t)).toEqual(want);
  });

  it("keys a thread and a pull request apart", () => {
    expect(pluginMenuKey({ kind: "thread", id: "x" })).not.toBe(pluginMenuKey({ kind: "pr", ref: "x" }));
  });
});

describe("parsePluginMenu", () => {
  it.each([
    ["not JSON", "{", []],
    ["not a list", "{}", []],
    ["a bare list (an older daemon)", "[]", []],
    ["null (no plugin)", "null", []],
    [
      "a group with its title and display name missing falls back to the names",
      JSON.stringify({ groups: [{ plugin: "p", commands: [{ name: "plugin.p.a", arg: "thread" }] }] }),
      [{ plugin: "p", displayName: "p", commands: [{ name: "plugin.p.a", title: "plugin.p.a", confirm: false, arg: "thread", available: true }] }],
    ],
    [
      "a command without its arg is left out, and its group with it",
      JSON.stringify({ groups: [{ plugin: "p", displayName: "P", commands: [{ name: "plugin.p.a", title: "A" }] }] }),
      [],
    ],
    [
      "confirm and available as given",
      JSON.stringify({ groups: [{ plugin: "p", displayName: "P", commands: [{ name: "plugin.p.a", title: "A", confirm: true, arg: "pr", available: false, reason: "checks" }] }] }),
      [{ plugin: "p", displayName: "P", commands: [{ name: "plugin.p.a", title: "A", confirm: true, arg: "pr", available: false }] }],
    ],
  ])("%s", (_, json, want) => {
    expect(parsePluginMenu(json)).toEqual(want);
  });
});
