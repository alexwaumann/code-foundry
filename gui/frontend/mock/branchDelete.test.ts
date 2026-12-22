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
])("project.branch.delete --remote with force $force$says", async ({ force, says, baseRef, state }) => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.name === "code-foundry");
  if (!project) throw new Error("no project");
  world.gh.mark(project.githubSlug, 145, { baseRef: "release/v0.3" });
  const res = await world.invoke("project.branch.delete", create(UiContextSchema), { project: project.id, branch: "release/v0.3", remote: "true", force }, true);
  expect(typeof res === "string" ? res : res.message).toMatch(new RegExp(`^deleted branch release/v0\\.3 .*on origin${says}$`));
  expect(world.gh.prDetails.get(project.githubSlug, 145, false).pullRequest).toMatchObject({ baseRef, state });
});
