// @vitest-environment node
import { create } from "@bufbuild/protobuf";
import { expect, it } from "vitest";
import { CallOrigin, UiContextSchema } from "../src/gen/codefoundry/v1/command_pb";
import type { InvokeOut } from "./gitops";
import { findTab } from "./layoutcore/model";
import { World } from "./world";

// composer.open --worktree (commands_composer_drafts.go): the checkout names the project, and its
// path waits in the empty composer's params for the window, with worktreeChosen only for a choice
// of the user's (a click in a page); one that is another project's or nobody's is refused.
it("opens the composer on a checkout, chosen only by a click", async () => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.git !== false && p.worktrees.length > 1);
  const other = [...world.projects.values()].find((p) => p !== project && p.git !== false);
  const checkout = project?.worktrees.find((w) => !w.isMain)?.path ?? "";
  expect(checkout).not.toBe("");
  const page = create(UiContextSchema, { origin: CallOrigin.PAGE });
  const thread = create(UiContextSchema, { origin: CallOrigin.CLI, activeThreadId: "s-1" });
  const params = async (ctx: typeof page, args: Record<string, string>) => {
    const out = (await world.invoke("composer.open", ctx, args, true, true)) as InvokeOut;
    return findTab(world.layout.state(), out.layoutTab ?? "")?.tab.params;
  };
  expect(await params(page, { worktree: checkout, focus: "true" })).toEqual({ project: project?.id, worktree: checkout, worktreeChosen: "true" });
  expect(await params(page, { worktree: checkout })).toEqual({ project: project?.id, worktree: checkout });
  expect(await params(thread, { worktree: `${checkout}/`, focus: "true" })).toEqual({ project: project?.id, worktree: checkout });
  await expect(world.invoke("composer.open", page, { worktree: checkout, project: other?.id ?? "" }, true, true)).rejects.toThrow(`is a checkout of project ${project?.name ?? ""}, not of ${other?.name ?? ""}`);
  await expect(world.invoke("composer.open", page, { worktree: "/nowhere" }, true, true)).rejects.toThrow("no project has a checkout at /nowhere");
  await expect(world.invoke("composer.open", page, { worktree: checkout, "no-project": "true" }, true, true)).rejects.toThrow("not with --no-project");
});
