// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import { PullRequestState } from "../src/gen/codefoundry/v1/gh_pb";
import { World } from "./world";

// The answers of TestDeleteBranchStackedPullRequests (internal/api) and TestProjectBranchDelete (internal/command).
it.each([
  { force: "false", says: "; moved #145 to main", baseRef: "main", state: PullRequestState.OPEN },
  { force: "true", says: "; GitHub closes #145, based on it", baseRef: "release/v0.3", state: PullRequestState.CLOSED },
])("git.branch.delete --remote with force $force$says", async ({ force, says, baseRef, state }) => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.name === "code-foundry");
  if (!project) throw new Error("no project");
  world.gh.mark(project.githubSlug, 145, { baseRef: "release/v0.3" });
  const res = await world.invoke("git.branch.delete", create(UiContextSchema), { project: project.id, branch: "release/v0.3", remote: "true", force }, true);
  expect(typeof res === "string" ? res : res.message).toMatch(new RegExp(`^deleted branch release/v0\\.3 .*on origin${says}$`));
  expect(world.gh.prDetails.get(project.githubSlug, 145, false).pullRequest).toMatchObject({ baseRef, state });
});

// The undo of TestDeleteBranchRecordsItsUndo (internal/store/project) and TestProjectBranchDeleteUndo (internal/command).
it("git.branch.delete's undo makes the branch again where it went from, once; nobody calls git.branch.restore", async () => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.name === "code-foundry");
  if (!project) throw new Error("no project");
  const window = create(UiContextSchema, { activeView: "projects" });
  const del = await world.invoke("git.branch.delete", window, { project: project.id, branch: "release/v0.3", remote: "true" }, true);
  if (typeof del === "string" || !del.undoJson) throw new Error("no undo");
  const undo = JSON.parse(del.undoJson) as { undoId: string; label: string; class: string; loses?: string };
  expect(undo).toMatchObject({ label: "Deleted branch “release/v0.3” here and on origin", class: "compensating", loses: "Pull requests moved off it stay where they went" });
  const deleted = JSON.parse(del.resultJson) as { originCommit?: string };
  await expect((async () => world.invoke("git.branch.restore", window, { project: project.id, branch: "release/v0.3", "origin-commit": deleted.originCommit ?? "" }, true))()).rejects.toThrow(/is an undo's way back/);

  const back = await world.invoke("undo.run", window, { undo: undo.undoId }, true);
  expect(JSON.parse(typeof back === "string" ? "{}" : back.resultJson)).toMatchObject({ done: ["origin/release/v0.3"], refused: [] });
  expect(world.listRefs(project.id).refs).toContain("origin/release/v0.3");
  // It was used: a second press finds none.
  await expect((async () => world.invoke("undo.run", window, { undo: undo.undoId }, true))()).rejects.toThrow(/was used already|no undo/);
});
