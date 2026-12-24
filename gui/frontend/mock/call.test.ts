import { describe, expect, it } from "vitest";
import table from "../../../internal/command/testdata/calls.json";
import { ArgType } from "../src/gen/codefoundry/v1/command_pb";
import { formatCall, sameCall, titleFor } from "./call";
import type { ArgDef, CmdDef, RowDef } from "./command";

const types: Record<string, ArgType> = { string: ArgType.STRING, enum: ArgType.ENUM, bool: ArgType.BOOL, int: ArgType.INT };
const args = table.args.map((a) => ({ ...a, type: types[a.type], id: a.id ?? "", enumValues: a.enum ?? [], positional: a.positional ?? false })) as unknown as ArgDef[];
const cmd = { name: "x.do", args } as CmdDef;

/** The daemon's own spellings (internal/command TestCallSpellings). */
describe("a call as a person writes it", () => {
  it.each(table.calls)("$call", ({ call, args: given, also }) => {
    expect(formatCall("x.do", args, given as unknown as Record<string, string>)).toBe(call);
    for (const spelled of also ?? []) expect(sameCall(cmd, spelled)).toBe(call);
  });

  it.each(table.unreadable)("leaves %s as it is", (call) => {
    expect(sameCall(cmd, call)).toBe(call);
  });
});

it("a call has the title of the row that says most about it", () => {
  const rows = [
    { args: { direction: "left" }, title: "Left" },
    { args: { direction: "left", focus: "true" }, title: "Left with Focus" },
  ] as unknown as RowDef[];
  const title = (a: Record<string, string>) => titleFor("Do", rows, new Set(Object.keys(a)), a);
  expect(title({})).toBe("Do");
  expect(title({ direction: "right" })).toBe("Do");
  expect(title({ direction: "left", size: "3" })).toBe("Left");
  expect(title({ direction: "left", focus: "true" })).toBe("Left with Focus");
});
