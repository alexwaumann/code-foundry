import { describe, expect, it } from "vitest";
import type { ArgSpecView, CommandView } from "@/api/command";
import { argChoices, groupByCategory, previousArg, promptedArgs, startPrompt, submitArg, UNSET_CHOICE, validateArg } from "./args";

function arg(over: Partial<ArgSpecView>): ArgSpecView {
  return { name: "x", type: "string", required: true, description: "", enumValues: [], defaultValue: "", ...over };
}

function cmd(over: Partial<CommandView>): CommandView {
  return { name: "c", title: "C", description: "", category: "Misc", args: [], keybindings: [], available: true, ...over };
}

describe("validateArg", () => {
  it.each([
    ["string keeps spaces", arg({}), "  a b ", { ok: true, value: "  a b " }],
    ["required empty", arg({}), "", { ok: false, error: "x is required" }],
    ["empty uses default", arg({ defaultValue: "d" }), "", { ok: true, value: "d" }],
    ["optional empty", arg({ required: false }), "", { ok: true, value: "" }],
    ["int ok", arg({ type: "int" }), " 42 ", { ok: true, value: "42" }],
    ["int negative", arg({ type: "int" }), "-3", { ok: true, value: "-3" }],
    ["int bad", arg({ type: "int" }), "4.2", { ok: false, error: "x must be a whole number" }],
    ["bool yes", arg({ type: "bool" }), "Yes", { ok: true, value: "true" }],
    ["bool 0", arg({ type: "bool" }), "0", { ok: true, value: "false" }],
    ["bool bad", arg({ type: "bool" }), "maybe", { ok: false, error: "x must be true or false" }],
    ["enum ok", arg({ type: "enum", enumValues: ["opus", "sonnet"] }), "sonnet", { ok: true, value: "sonnet" }],
    ["enum bad", arg({ type: "enum", enumValues: ["opus", "sonnet"] }), "gpt", { ok: false, error: "x must be one of opus, sonnet" }],
    ["path untouched (~ expanded daemon-side)", arg({ type: "path" }), " ~/src ", { ok: true, value: "~/src" }],
    ["path loses a trailing slash", arg({ type: "path" }), "~/src/app//", { ok: true, value: "~/src/app" }],
    ["root path stays", arg({ type: "path" }), "/", { ok: true, value: "/" }],
  ])("%s", (_name, spec, raw, want) => {
    expect(validateArg(spec, raw)).toEqual(want);
  });
});

describe("argChoices", () => {
  it.each([
    [arg({ type: "enum", enumValues: ["a", "b"] }), ["a", "b"]],
    [arg({ type: "bool" }), ["false", "true"]],
    [arg({ type: "bool", defaultValue: "true" }), ["true", "false"]],
    [arg({ type: "path" }), null],
    [arg({ type: "enum", required: false, enumValues: ["low", "high"] }), [UNSET_CHOICE, "low", "high"]],
    [arg({ type: "enum", required: false, enumValues: ["low", "high"], defaultValue: "high" }), ["low", "high"]],
  ])("%#", (spec, want) => {
    expect(argChoices(spec)).toEqual(want);
  });
});

describe("optional enum prompts (thread.new model/effort)", () => {
  const c = cmd({
    name: "thread.new",
    args: [
      arg({ name: "worktree", type: "path", required: false }),
      arg({ name: "model", type: "enum", required: false, enumValues: ["opus", "sonnet"], defaultValue: "opus" }),
      arg({ name: "effort", type: "enum", required: false, enumValues: ["low", "high"] }),
      arg({ name: "prompt", required: false }),
    ],
  });

  it("prompts enums even when optional, not other optional args", () => {
    expect(promptedArgs(c).map((a) => a.name)).toEqual(["model", "effort"]);
  });

  it("asks none of the place args: a tab it opens goes where the placement rules say", () => {
    const place = ["edge", "outer"].map((name) => arg({ name, type: "enum", required: false, enumValues: ["left", "right", "top", "bottom"] }));
    expect(promptedArgs(cmd({ name: "mcp.open", args: [arg({ name: "thread", required: false }), ...place] }))).toEqual([]);
  });

  it("asks no enum of a command with a live list: the one picked has its own (Run Action's mode)", () => {
    const mode = arg({ name: "mode", type: "enum", required: false, enumValues: ["terminal", "background"] });
    expect(promptedArgs(cmd({ name: "action.run", args: [arg({ name: "action", required: true }), mode] })).map((a) => a.name)).toEqual(["action"]);
  });

  it("sends the picked value, and omits an optional enum left at Default", () => {
    const s1 = submitArg(startPrompt(c), "sonnet");
    if (s1.kind !== "next") throw new Error("expected next");
    expect(submitArg(s1.prompt, UNSET_CHOICE)).toEqual({ kind: "done", values: { model: "sonnet" } });
    expect(submitArg(s1.prompt, "high")).toEqual({ kind: "done", values: { model: "sonnet", effort: "high" } });
  });
});

describe("a command with rows", () => {
  const args = [
    arg({ name: "tab" }),
    arg({ name: "edge", type: "enum", required: false, enumValues: ["left", "right"] }),
    arg({ name: "scope", type: "enum", required: false, enumValues: ["all", "one"] }),
  ];

  it("is asked for what it requires and a row does not give, and for an optional arg only where the row says so", () => {
    expect(promptedArgs(cmd({ args, asks: [] })).map((a) => a.name)).toEqual(["tab"]);
    expect(promptedArgs(cmd({ args, call: "c t-1", given: { tab: "t-1" }, asks: [] }))).toEqual([]);
    expect(promptedArgs(cmd({ args, call: "c --edge right", given: { tab: "t-1", edge: "right" }, asks: ["edge"] })).map((a) => [a.name, a.defaultValue])).toEqual([["edge", "right"]]);
  });

  it("sends what the row gives with what was picked", () => {
    const p = startPrompt(cmd({ args, given: { tab: "t-1", edge: "right" }, asks: ["edge"] }));
    expect(submitArg(p, "left")).toEqual({ kind: "done", values: { tab: "t-1", edge: "left" } });
    expect(submitArg(p, "")).toEqual({ kind: "done", values: { tab: "t-1", edge: "right" } });
  });
});

describe("live pick-list prompts (palette/liveArgs)", () => {
  const optional = (name: string) => arg({ name, required: false });

  it.each([
    ["space.focus asks for its space, not --index or --focus", cmd({ name: "space.focus", args: [optional("space"), arg({ name: "index", type: "int", required: false }), arg({ name: "focus", type: "bool", required: false })] }), ["space"]],
    ["theme.delete asks for its theme, not --file", cmd({ name: "theme.delete", args: [optional("theme"), optional("file")] }), ["theme"]],
    ["another command's optional args of the same name are not asked", cmd({ name: "space.rename", args: [optional("space"), arg({ name: "name" })] }), ["name"]],
  ])("%s", (_name, c, want) => {
    expect(promptedArgs(c).map((a) => a.name)).toEqual(want);
  });
});

describe("arg prompt sequence", () => {
  const c = cmd({
    args: [arg({ name: "branch" }), arg({ name: "base", required: false }), arg({ name: "n", type: "int" })],
  });

  it("prompts only required args, in order", () => {
    expect(promptedArgs(c).map((a) => a.name)).toEqual(["branch", "n"]);
  });

  it("collects values, reports errors without advancing, and finishes", () => {
    const p0 = startPrompt(c);
    const s1 = submitArg(p0, "feat/x");
    expect(s1.kind).toBe("next");
    if (s1.kind !== "next") return;
    expect(submitArg(s1.prompt, "abc")).toEqual({ kind: "error", error: "n must be a whole number" });
    expect(submitArg(s1.prompt, "3")).toEqual({ kind: "done", values: { branch: "feat/x", n: "3" } });
  });

  it("goes back and forgets the previous value", () => {
    const s1 = submitArg(startPrompt(c), "feat/x");
    if (s1.kind !== "next") throw new Error("expected next");
    const back = previousArg(s1.prompt);
    expect(back?.index).toBe(0);
    expect(back?.values).toEqual({});
    expect(back && previousArg(back)).toBeNull();
  });
});

describe("groupByCategory", () => {
  it("sorts categories and titles", () => {
    const groups = groupByCategory([cmd({ name: "b", title: "Zed", category: "T" }), cmd({ name: "a", title: "Alpha", category: "T" }), cmd({ name: "c", title: "Mid", category: "R" })]);
    expect(groups.map(([cat, list]) => [cat, list.map((x) => x.title)])).toEqual([
      ["R", ["Mid"]],
      ["T", ["Alpha", "Zed"]],
    ]);
  });
});
