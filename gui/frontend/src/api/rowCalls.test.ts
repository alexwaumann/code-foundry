import { expect, it } from "vitest";
import { commands } from "../../mock/gen/commands.json";
import * as rowCalls from "./rowCalls";

it("names only rows the daemon declares", () => {
  const declared = new Set(commands.flatMap((c) => (c.rows ?? []).map((r) => r.call)));
  expect(Object.values(rowCalls).filter((call) => !declared.has(call))).toEqual([]);
});
