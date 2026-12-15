import { useEffect } from "react";
import { retitleTab } from "@/shell/host";
import { useProjectsStore } from "@/stores/projects";
import { FROM_THREAD, type DiffTarget } from "@/surfaces/diffTarget";
import { inProject } from "./files";

/** Names the tab: what its thread called it, or the two sides compared ("" while they are not known). */
export function useDiffName(tabId: string, tabTitle: string, target: DiffTarget, sides: string): void {
  const { project, own, thread, heading } = target;
  const name = useProjectsStore((s) => s.byId[project]?.name ?? project);
  const named = heading ? inProject(heading, { project: name, own }) : !sides ? tabTitle : thread ? `${FROM_THREAD} · ${sides}` : sides;
  useEffect(() => {
    if (named !== tabTitle) retitleTab("current", tabId, named);
  }, [named, tabTitle, tabId]);
}
