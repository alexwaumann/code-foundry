// @vitest-environment node
import { expect, it } from "vitest";
import type { WorktreeListResult } from "../src/pagelib/operations";
import { World } from "./world";

// worktree.list's cleanup.heldBy (pageop worktree_list.go): of a removable worktree, the thread
// on it, else a terminal open in it; nothing of one that cleanup keeps anyway.
it("says what holds a removable worktree", async () => {
  const world = new World();
  const project = [...world.projects.values()].find((p) => p.git !== false) ?? null;
  expect(project).not.toBeNull();
  const polish = world.addLeftovers(project?.id ?? "", true).at(-1) ?? "";
  const held = async (path: string) => {
    const list = (await world.operationResult("worktree.list", { project: project?.id })) as WorktreeListResult;
    return list.items.find((w) => w.path === path)?.cleanup;
  };
  expect(await held(polish)).toEqual({ removable: true, reason: expect.any(String) as string });
  const t = world.create(["/bin/zsh", "-l"], `${polish}/src`, {}, "shell");
  expect((await held(polish))?.heldBy).toEqual({ terminal: t.id });
  const main = project?.worktrees.find((w) => w.isMain)?.path ?? "";
  world.create(["/bin/zsh", "-l"], main, {}, "shell");
  expect((await held(main))?.heldBy).toBeUndefined();
});
