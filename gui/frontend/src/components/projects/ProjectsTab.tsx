import { useCallback, useMemo } from "react";
import { DefaultView } from "@/components/plugin/DefaultView";
import type { LocationChange, ProjectsLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { movedProjects, projectsLocation } from "@/surfaces/pageLocation";

/**
 * A Projects tab: the page its params name, drawn by the `projects` view the user chose. The row
 * that project.open --worktree asked for goes once the page's cursor is on it, and otherwise once
 * the tab leaves the screen (stores/projectsAsk.ts).
 */
export function ProjectsTab({ tabId, params }: { tabId: string; params: Readonly<Record<string, string>> }) {
  const json = JSON.stringify(projectsLocation(params));
  const location = useMemo(() => JSON.parse(json) as ProjectsLocation | null, [json]);
  const keep = useCallback((change: LocationChange) => { setTabParams("current", tabId, (now) => movedProjects(now, change)); }, [tabId]);
  return <DefaultView view="projects" tabId={tabId} location={location} keep={keep} />;
}
