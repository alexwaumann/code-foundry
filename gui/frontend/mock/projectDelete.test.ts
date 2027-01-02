// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

const window = create(UiContextSchema, { activeView: "projects" });
const terminal = create(UiContextSchema, { origin: CallOrigin.CLI });

function made(res: Awaited<ReturnType<World["invoke"]>>): { id: string } {
  return JSON.parse(typeof res === "string" ? "{}" : res.resultJson) as { id: string };
}

// TestProjectDeleteUndo (internal/command) and the deletion story (internal/daemon/daemontest):
// the delete is asked everywhere, the window's too; its undo brings the project back with its
// action and its place in a workspace. The Add Project dialog's cleanup records none.
it("project.delete keeps its question, and its undo brings the project back", async () => {
  const world = new World();
  const p = made(await world.invoke("project.new", window, { name: "fresh" }));
  const shop = world.addWorkspace("Shop", ["code-foundry", p.id]);
  const action = made(await world.invoke("action.add", window, { project: p.id, name: "Deploy", command: "TOKEN=hunter2 ./deploy" }));
  for (const ctx of [window, terminal]) {
    await expect((async () => world.invoke("project.delete", ctx, { project: p.id }))()).rejects.toBeInstanceOf(ConfirmNeeded);
  }
  expect(world.projects.has(p.id)).toBe(true);

  const res = await world.invoke("project.delete", window, { project: p.id }, true);
  if (typeof res === "string" || !res.undoJson) throw new Error("no undo");
  expect(res.message).toBe("deleted fresh: its folder goes to the Trash when its undo runs out");
  const undo = JSON.parse(res.undoJson) as { undoId: string; label: string; class: string };
  expect(undo).toMatchObject({ label: "Deleted project “fresh”", class: "exact" });
  expect(world.projects.has(p.id)).toBe(false);
  expect(JSON.stringify(world.undos.items("user"))).not.toContain("hunter2");

  const back = await world.invoke("undo.run", window, { undo: undo.undoId });
  expect(JSON.parse(typeof back === "string" ? "{}" : back.resultJson)).toMatchObject({
    done: [`project:${p.id}`, `action:${action.id}`, `member:${shop.id}`],
    refused: [],
  });
  expect(world.actions.ofProject(p.id)).toMatchObject([{ id: action.id, name: "Deploy" }]);
  expect(world.workspaces.get(shop.id)?.members).toContain(p.id);

  const before = world.undos.items("user").length;
  const cleanup = await world.invoke("project.delete", window, { project: p.id, untouched: "true" }, true);
  expect(cleanup).toBe("deleted fresh: its folder is in the Trash");
  expect(world.undos.items("user")).toHaveLength(before);
});
