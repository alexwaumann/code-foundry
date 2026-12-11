import { afterEach, describe, expect, it } from "vitest";
import type { SlashCommandView } from "@/api/slashCommands";
import { loadBuiltinCommands, resetBuiltinCommands, useBuiltinCommandsStore } from "./builtinCommands";

const cmd = (name: string): SlashCommandView => ({ name, description: `${name}.`, argumentHint: "", aliases: [], builtin: true });
const commands = () => useBuiltinCommandsStore.getState().commands;

afterEach(resetBuiltinCommands);

describe("Claude Code's own slash commands", () => {
  it("loads the list, and concurrent loads share one request", async () => {
    let calls = 0;
    const list = () => {
      calls++;
      return Promise.resolve([cmd("compact"), cmd("context")]);
    };
    await Promise.all([loadBuiltinCommands(list), loadBuiltinCommands(list)]);
    expect(calls).toBe(1);
    expect(commands().map((c) => c.name)).toEqual(["compact", "context"]);
  });

  it("keeps the same array when a reload brings the same list, and takes a changed one", async () => {
    await loadBuiltinCommands(() => Promise.resolve([cmd("compact")]));
    const first = commands();
    await loadBuiltinCommands(() => Promise.resolve([cmd("compact")]));
    expect(commands()).toBe(first);
    await loadBuiltinCommands(() => Promise.resolve([cmd("compact"), cmd("goal")]));
    expect(commands().map((c) => c.name)).toEqual(["compact", "goal"]);
  });

  it("keeps what loaded before when the daemon could not read them or the request failed", async () => {
    await loadBuiltinCommands(() => Promise.resolve([cmd("compact")]));
    await loadBuiltinCommands(() => Promise.resolve([]));
    expect(commands().map((c) => c.name)).toEqual(["compact"]);
    await loadBuiltinCommands(() => Promise.reject(new Error("away")));
    expect(commands().map((c) => c.name)).toEqual(["compact"]);
  });

  it("offers nothing on a daemon without the call", async () => {
    await loadBuiltinCommands(() => Promise.reject(new Error("unimplemented")));
    expect(commands()).toEqual([]);
  });
});
