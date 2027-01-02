// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { ConfirmNeeded, World } from "./world";

const window = create(UiContextSchema, { activeView: "projects" });
const terminal = create(UiContextSchema, { origin: CallOrigin.CLI });

// TestProjectRemoveUndo (internal/command) and the removal story (internal/daemon/daemontest):
// the window removes at once and offers the undo, the terminal is asked; the undo brings the
// project back under its id, with its action and its place in a workspace. The list shows the
// undo's label, never an action's command.
it("project.remove asks only where the toast cannot take it back, and its undo brings the project back", async () => {
  const world = new World();
  const shop = world.addWorkspace("Shop", ["code-foundry", "dotfiles"], { primary: "dotfiles" });
  const added = await world.invoke("action.add", window, { project: "repo-dot", name: "Deploy", command: "TOKEN=hunter2 ./deploy" });
  const action = JSON.parse(typeof added === "string" ? "{}" : added.resultJson) as { id: string };
  await expect((async () => world.invoke("project.remove", terminal, { project: "repo-dot" }))()).rejects.toBeInstanceOf(ConfirmNeeded);
  expect(world.projects.has("repo-dot")).toBe(true);

  const res = await world.invoke("project.remove", window, { project: "repo-dot" });
  if (typeof res === "string" || !res.undoJson) throw new Error("no undo");
  const undo = JSON.parse(res.undoJson) as { undoId: string; label: string; class: string };
  expect(undo).toMatchObject({ label: "Removed project “dotfiles”", class: "exact" });
  expect(world.projects.has("repo-dot")).toBe(false);
  expect(world.workspaces.get(shop.id)).toMatchObject({ members: ["repo-cf"] });
  expect(JSON.stringify(world.undos.items("user"))).not.toContain("hunter2");
  await expect((async () => world.invoke("project.restore", window, { project: "repo-dot" }, true))()).rejects.toThrow(/is an undo's way back/);

  const back = await world.invoke("undo.run", window, { undo: undo.undoId });
  expect(JSON.parse(typeof back === "string" ? "{}" : back.resultJson)).toMatchObject({
    done: ["project:repo-dot", `action:${action.id}`, `member:${shop.id}`, `primary:${shop.id}`],
    refused: [],
  });
  expect(world.projects.get("repo-dot")).toMatchObject({ name: "dotfiles" });
  expect(world.actions.ofProject("repo-dot")).toMatchObject([{ id: action.id, name: "Deploy" }]);
  expect(world.workspaces.get(shop.id)).toMatchObject({ members: ["repo-cf", "repo-dot"], defaultPrimary: "repo-dot" });
});
