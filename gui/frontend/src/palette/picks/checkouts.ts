import type { UiContextView } from "@/api/command";
import type { PickerRow } from "@/lib/pickerItems";
import { tildify } from "@/lib/path";
import { worktreeContext } from "@/stores/context";
import { useProjectsStore } from "@/stores/projects";
import type { PickKind } from "./kind";

/**
 * The projects' checkouts as rows, grouped under each project's name: its main folder ("Project
 * folder") with `main`, and its worktrees by branch, each with its folder as muted text. The id is
 * the path, which no two checkouts share.
 */
function checkoutRows(main: boolean): PickerRow[] {
  const { byId, order } = useProjectsStore.getState();
  return order.flatMap((id) => {
    const p = byId[id];
    if (!p) return [];
    return p.worktrees.flatMap((w): PickerRow[] => {
      if (w.isMain && !main) return [];
      const name = w.isMain ? "Project folder" : w.branch || w.path.split("/").at(-1) || w.path;
      return [{ id: w.path, name, detail: tildify(w.path), icon: "", group: p.name, disabled: "" }];
    });
  });
}

/** The context of a command on the checkout at `path`, as the Projects page's rows run it. */
function checkoutContext(path: string): UiContextView {
  const { byId, order } = useProjectsStore.getState();
  const projectId = order.find((id) => byId[id]?.worktrees.some((w) => w.path === path)) ?? "";
  return worktreeContext(projectId, path);
}

/** A worktree of a project, not its main folder: Remove Worktree…. */
export const worktreePick: PickKind = {
  placeholder: "Search worktrees…",
  inFront: (ctx) => ctx.activeWorktreePath !== "",
  context: checkoutContext,
  rows: () => checkoutRows(false),
};

/** Any checkout of a project, its main folder or a worktree: Run Action…, which runs in one. */
export const checkoutPick: PickKind = {
  placeholder: "Search checkouts…",
  inFront: (ctx) => ctx.activeWorktreePath !== "",
  context: checkoutContext,
  rows: () => checkoutRows(true),
};
