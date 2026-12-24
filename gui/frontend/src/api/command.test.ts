import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { ArgType, CommandSchema } from "@/gen/codefoundry/v1/command_pb";
import { callName, callOf, toCommandViews } from "./command";

it("a command lists before its rows, each a view of its own", () => {
  const args = [{ name: "direction", type: ArgType.ENUM, enumValues: ["left", "right"] }];
  const views = toCommandViews(
    create(CommandSchema, {
      name: "pane.focus", title: "Focus Pane", category: "Layout", args, available: true, noPalette: true, requiresConfirmation: true,
      rows: [{ call: "pane.focus left", args: { direction: "left" }, title: "Focus Pane Left", description: "To the left.", category: "Layout", keybindings: ["cmd+l"], available: false, ask: ["direction"] }],
    }),
  );
  expect(views.map(callOf)).toEqual(["pane.focus", "pane.focus left"]);
  expect(views.map((v) => callName(callOf(v)))).toEqual(["pane.focus", "pane.focus"]);
  expect(views[0]).toMatchObject({ title: "Focus Pane", noPalette: true, asks: [], keybindings: [] });
  expect(views[1]).toMatchObject({ title: "Focus Pane Left", given: { direction: "left" }, asks: ["direction"], keybindings: ["cmd+l"], available: false, requiresConfirmation: true });
  expect(views[1]).not.toHaveProperty("noPalette");
});

it("a command without rows says nothing of what to ask", () => {
  expect(toCommandViews(create(CommandSchema, { name: "tab.close", title: "Close Tab" }))).toEqual([expect.not.objectContaining({ asks: expect.anything() as unknown })]);
});
