import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view, type ProjectsLocation } from "@cf/view";
import { IndexPage } from "./indexPage.js";
import { GoContext, PlaceContext, type Place } from "./page.js";
import { ProjectPage } from "./projectPage.js";
import { WorkspacePage } from "./workspacePage.js";

/**
 * The Projects pages: the index, a project's and a workspace's. In the app's Projects tab the tab's
 * location says which, and a move goes through the app's own commands (project.open,
 * workspace.open), as any other page's would, so that the app decides what draws the page moved
 * to; a move that no click started changes the page's own tab (PlaceContext). In a tab of the
 * plugin's own the page keeps it itself.
 */
function App() {
  const snapshot = useView<unknown, ProjectsLocation>();
  const [own, setOwn] = useState<Place>({});
  const hosted = !!snapshot?.inHostTab;
  const go = useCallback((to: Place) => {
    if (!hosted) setOwn(to);
    else if (to.workspace) void view.invoke("workspace.open", { workspace: to.workspace });
    else void view.invoke("project.open", to.project ? { project: to.project } : {});
  }, [hosted]);
  const place = useCallback((to: Place) => {
    if (!hosted) setOwn(to);
    else view.setLocation?.({ project: to.project ?? null, workspace: to.workspace ?? null });
  }, [hosted]);
  // The row asked for goes once the page's cursor is on it, so that it can be asked for again.
  const revealed = useCallback(() => view.setLocation?.({ worktree: null }), []);
  if (!snapshot) return null;
  const at: ProjectsLocation = hosted ? (snapshot.location ?? {}) : own;
  // Each page keys on what it shows: everything of the one before goes with it.
  return (
    <GoContext.Provider value={go}>
      <PlaceContext.Provider value={place}>
        {at.project ? (
          <ProjectPage key={`p:${at.project}`} id={at.project} reveal={at.worktree ?? ""} onRevealed={revealed} />
        ) : at.workspace ? (
          <WorkspacePage key={`w:${at.workspace}`} id={at.workspace} />
        ) : (
          <IndexPage />
        )}
      </PlaceContext.Provider>
    </GoContext.Provider>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
