// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

const window = create(UiContextSchema, { activeView: "projects" });
const terminal = create(UiContextSchema, { origin: CallOrigin.CLI });

// TestWorkspaceRemoveUndo (internal/command): the window removes at once and offers the undo, the
// terminal is asked; the undo brings the workspace back with its id, and leaves it where a
// workspace of its name was made since.
it("workspace.remove asks only where the toast cannot take it back, and its undo brings it back", async () => {
  const world = new World();
  const w = world.addWorkspace("Shop", ["code-foundry", "dotfiles"], { primary: "dotfiles" });
  await expect((async () => world.invoke("workspace.remove", terminal, { workspace: "Shop" }))()).rejects.toBeInstanceOf(ConfirmNeeded);
  expect(world.workspaces.has(w.id)).toBe(true);

  const res = await world.invoke("workspace.remove", window, { workspace: "Shop" });
  if (typeof res === "string" || !res.undoJson) throw new Error("no undo");
  const undo = JSON.parse(res.undoJson) as { undoId: string; label: string; class: string };
  expect(undo).toMatchObject({ label: "Removed workspace “Shop”", class: "exact" });
  expect(world.workspaces.has(w.id)).toBe(false);
  await expect((async () => world.invoke("workspace.restore", window, { workspace: w.id }, true))()).rejects.toThrow(/is an undo's way back/);

  const back = await world.invoke("undo.run", window, { undo: undo.undoId });
  expect(JSON.parse(typeof back === "string" ? "{}" : back.resultJson)).toMatchObject({ done: [w.id], refused: [] });
  expect(world.workspaces.get(w.id)).toMatchObject({ name: "Shop", members: ["repo-cf", "repo-dot"], defaultPrimary: "repo-dot" });

  const again = await world.invoke("workspace.remove", window, { workspace: "Shop" });
  if (typeof again === "string" || !again.undoJson) throw new Error("no undo");
  world.addWorkspace("Shop", ["writing"]);
  const refused = await world.invoke("undo.run", window, { undo: (JSON.parse(again.undoJson) as { undoId: string }).undoId });
  expect(JSON.parse(typeof refused === "string" ? "{}" : refused.resultJson)).toMatchObject({ done: [], refused: [{ part: w.id, code: "changed", error: "a workspace named “Shop” was made since" }] });
  expect(world.workspaces.has(w.id)).toBe(false);
});
