import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view, type ProjectsLocation } from "@cf/view";
import { IndexPage } from "./indexPage.js";
import { GoContext, type Place } from "./page.js";
import { ProjectPage } from "./projectPage.js";
import { WorkspacePage } from "./workspacePage.js";

/**
 * The Projects pages: the index, a project's and a workspace's. In the app's Projects tab the tab's
 * location says which, and moving changes it, so that the tab and project.open agree; in a tab of
 * the plugin's own the page keeps it itself.
 */
function App() {
  const snapshot = useView<unknown, ProjectsLocation>();
  const [own, setOwn] = useState<Place>({});
  const hosted = !!snapshot?.inHostTab;
  const go = useCallback((to: Place) => {
    if (hosted) view.setLocation?.({ project: to.project ?? null, workspace: to.workspace ?? null });
    else setOwn(to);
  }, [hosted]);
  // The row asked for goes once the page's cursor is on it, so that it can be asked for again.
  const revealed = useCallback(() => view.setLocation?.({ worktree: null }), []);
  if (!snapshot) return null;
  const at: ProjectsLocation = hosted ? (snapshot.location ?? {}) : own;
  // Each page keys on what it shows: everything of the one before goes with it.
  return (
    <GoContext.Provider value={go}>
      {at.project ? (
        <ProjectPage key={`p:${at.project}`} id={at.project} reveal={at.worktree ?? ""} onRevealed={revealed} />
      ) : at.workspace ? (
        <WorkspacePage key={`w:${at.workspace}`} id={at.workspace} />
      ) : (
        <IndexPage />
      )}
    </GoContext.Provider>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
