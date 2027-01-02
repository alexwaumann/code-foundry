import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view, type ProjectLocation } from "@cf/view";
import { IndexPage } from "./indexPage.js";
import { GoContext, HostedContext, type Place } from "./page.js";
import { ProjectPage } from "./projectPage.js";
import { WorkspacePage } from "./workspacePage.js";

/**
 * The Projects pages: the index (surface `page`), a project's (`project`) and a workspace's
 * (`workspace`), one document for the three. The model says which page: its projectId or its
 * workspaceId. In the app's Projects tab a move goes through the app's own commands
 * (project.open, workspace.open), as any other page's would, and the app decides what draws the
 * page moved to: this document again when it draws that view too. In a tab of the plugin's own
 * the page moves itself.
 */
function App() {
  const snapshot = useView<{ projectId?: string; workspaceId?: string }, ProjectLocation>();
  const [own, setOwn] = useState<Place | null>(null);
  const hosted = !!snapshot?.inHostTab;
  const go = useCallback((to: Place) => {
    if (!hosted) setOwn(to);
    else if (to.workspace) void view.invoke("workspace.open", { workspace: to.workspace });
    else void view.invoke("project.open", to.project ? { project: to.project } : {});
  }, [hosted]);
  // The row asked for goes once the page's cursor is on it, so that it can be asked for again.
  const revealed = useCallback(() => view.setLocation?.({ worktree: null }), []);
  if (!snapshot) return null;
  const { projectId, workspaceId } = snapshot.model ?? {};
  const given: Place = projectId ? { project: projectId } : workspaceId ? { workspace: workspaceId } : {};
  const at = hosted || !own ? given : own;
  const reveal = hosted ? (snapshot.location?.worktree ?? "") : "";
  // Each page keys on what it shows: everything of the one before goes with it.
  return (
    <GoContext.Provider value={go}>
      <HostedContext.Provider value={hosted}>
        {at.project ? (
          <ProjectPage key={`p:${at.project}`} id={at.project} reveal={reveal} onRevealed={revealed} />
        ) : at.workspace ? (
          <WorkspacePage key={`w:${at.workspace}`} id={at.workspace} />
        ) : (
          <IndexPage />
        )}
      </HostedContext.Provider>
    </GoContext.Provider>
  );
}

createRoot(document.getElementById("app")!).render(<App />);
