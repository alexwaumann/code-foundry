import { useCallback, useMemo, useState } from "react";
import { DefaultView } from "@/components/plugin/DefaultView";
import type { LocationChange, ProjectLocation } from "@/pagelib/view";
import { setTabParams } from "@/shell/host";
import { useProjectsStore } from "@/stores/projects";
import { useWorkspacesStore } from "@/stores/workspaces";
import { movedProjects, projectsRoute, type ProjectsRoute } from "@/surfaces/pageLocation";

/**
 * A Projects tab: the page its params name, drawn by the view the user chose for it: `projects`
 * for the overview, `project` for a project's page, `workspace` for a workspace's. The row that
 * project.open --worktree asked for goes once the page's cursor is on it, and otherwise once the
 * tab leaves the screen (stores/projectsAsk.ts).
 */
export function ProjectsTab({ tabId, params }: { tabId: string; params: Readonly<Record<string, string>> }) {
  const route = useShownRoute(projectsRoute(params));
  const json = JSON.stringify(route.location);
  const location = useMemo(() => JSON.parse(json) as ProjectLocation | null, [json]);
  const keep = useCallback((change: LocationChange) => { setTabParams("current", tabId, (now) => movedProjects(now, change)); }, [tabId]);
  return <DefaultView view={route.view} tabId={tabId} target={route.target} location={location} keep={route.view === "project" ? keep : undefined} />;
}

/**
 * The overview in place of the page of a project or a workspace that went while the tab showed it,
 * whoever draws the page: the daemon then takes it out of the tab's params too
 * (internal/daemon/layout_places.go, also for a tab restored on one that went), and this is the
 * moment before that. Only once the page's project or workspace was there, as one just added comes
 * to the window after its page.
 */
function useShownRoute(route: ProjectsRoute): ProjectsRoute {
  const id = route.target?.slice(route.target.indexOf(":") + 1) ?? "";
  const project = useProjectsStore((s) => route.view === "project" && id in s.byId);
  const workspace = useWorkspacesStore((s) => route.view === "workspace" && id in s.byId);
  const present = project || workspace;
  const [seen, setSeen] = useState("");
  if (present && route.target && seen !== route.target) setSeen(route.target);
  return route.target && !present && seen === route.target ? OVERVIEW : route;
}

const OVERVIEW: ProjectsRoute = { view: "projects", location: null };
