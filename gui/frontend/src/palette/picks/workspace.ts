import { useWorkspacesStore } from "@/stores/workspaces";
import { workspaceContext } from "@/stores/context";
import { pickRow, type PickKind } from "./kind";

/** A workspace: its name, and how many projects it has as muted text. */
export const workspacePick: PickKind = {
  placeholder: "Search workspaces…",
  inFront: (ctx) => ctx.activeWorkspaceId !== "",
  context: workspaceContext,
  rows: () => {
    const { byId, order } = useWorkspacesStore.getState();
    return order.flatMap((id) => {
      const w = byId[id];
      if (!w) return [];
      const n = w.members.length;
      return [pickRow(w.id, w.name, `${String(n)} ${n === 1 ? "project" : "projects"}`)];
    });
  },
};
