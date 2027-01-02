import { tildify } from "@/lib/path";
import { projectContext } from "@/stores/context";
import { useProjectsStore } from "@/stores/projects";
import { pickRow, type PickKind } from "./kind";

/** A registered project: its name, and its folder as muted text, with a note when the folder is not there (Locate Project Folder… finds it). */
export const projectPick: PickKind = {
  placeholder: "Search projects…",
  inFront: (ctx) => ctx.activeProjectId !== "",
  context: projectContext,
  rows: () => {
    const { byId, order } = useProjectsStore.getState();
    return order.flatMap((id) => {
      const p = byId[id];
      return p ? [pickRow(p.id, p.name, p.folderGone ? `${tildify(p.path)} · folder not there` : tildify(p.path))] : [];
    });
  },
};
