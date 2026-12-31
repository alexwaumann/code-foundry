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
  expect(typeof res === "string" ? res : res.message).toMatch(new RegExp(`^deleted branch release/v0\\.3 .*on origin${says}(; git\\.branch\\.restore release/v0\\.3 .* makes it again)?$`));
  expect(world.gh.prDetails.get(project.githubSlug, 145, false).pullRequest).toMatchObject({ baseRef, state });
});

// The way back of TestRestoreBranch (internal/store/project) and TestProjectBranchRestore (internal/command).
it("git.branch.restore makes the branch again at the commits the delete gave, once", async () => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.name === "code-foundry");
  if (!project) throw new Error("no project");
  const del = await world.invoke("git.branch.delete", create(UiContextSchema), { project: project.id, branch: "release/v0.3", remote: "true" }, true);
  const deleted = JSON.parse(typeof del === "string" ? "{}" : del.resultJson) as { commit?: string; originCommit?: string };
  expect(deleted.originCommit).toMatch(/^[0-9a-f]{40}$/);
  const args = { project: project.id, branch: "release/v0.3", ...(deleted.commit && { commit: deleted.commit }), "origin-commit": deleted.originCommit ?? "" };
  const res = await world.invoke("git.branch.restore", create(UiContextSchema), args, true);
  expect(typeof res === "string" ? res : res.message).toMatch(/^made branch release\/v0\.3 again .*on origin at [0-9a-f]{40}$/);
  expect(world.listRefs(project.id).refs).toContain("origin/release/v0.3");
  // It is there again: a second Undo changes nothing.
  await expect((async () => world.invoke("git.branch.restore", create(UiContextSchema), args, true))()).rejects.toThrow(/exists again on origin; nothing changed/);
});
