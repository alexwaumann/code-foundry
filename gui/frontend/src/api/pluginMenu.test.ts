import { describe, expect, it } from "vitest";
import { parsePluginMenu, pluginMenuArgs, pluginMenuKey } from "./pluginMenu";

describe("pluginMenuArgs", () => {
  it.each([
    [{ kind: "thread", id: "s-1" } as const, { menu: "thread", thread: "s-1" }],
    [{ kind: "pr", ref: "octo/repo#12" } as const, { menu: "pr", repo: "octo/repo", number: "12" }],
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
    ["a bare list", "[]", []],
    ["null (no plugin)", "null", []],
    [
      "a command with its title and category missing falls back to the names",
      JSON.stringify({ items: [{ name: "plugin.p.a", plugin: "p", arg: "thread" }] }),
      [{ plugin: "p", displayName: "p", commands: [{ name: "plugin.p.a", title: "plugin.p.a", confirm: false, arg: "thread", available: true }] }],
    ],
    [
      "a command without its arg is left out, and its group with it",
      JSON.stringify({ items: [{ name: "plugin.p.a", title: "A", plugin: "p", category: "P" }] }),
      [],
    ],
    [
      "one plugin's commands in a row are one group",
      JSON.stringify({ items: [{ name: "plugin.p.a", plugin: "p", category: "P", arg: "thread" }, { name: "plugin.p.b", plugin: "p", category: "P", arg: "thread" }, { name: "plugin.q.a", plugin: "q", category: "Q", arg: "thread" }] }),
      [
        { plugin: "p", displayName: "P", commands: ["a", "b"].map((c) => ({ name: `plugin.p.${c}`, title: `plugin.p.${c}`, confirm: false, arg: "thread", available: true })) },
        { plugin: "q", displayName: "Q", commands: [{ name: "plugin.q.a", title: "plugin.q.a", confirm: false, arg: "thread", available: true }] },
      ],
    ],
    [
      "confirm and unavailable as given",
      JSON.stringify({ items: [{ name: "plugin.p.a", title: "A", kind: "action", category: "P", confirm: true, plugin: "p", arg: "pr", unavailable: "checks" }] }),
      [{ plugin: "p", displayName: "P", commands: [{ name: "plugin.p.a", title: "A", confirm: true, arg: "pr", available: false }] }],
    ],
  ])("%s", (_, json, want) => {
    expect(parsePluginMenu(json)).toEqual(want);
  });
});
