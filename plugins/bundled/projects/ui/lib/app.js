import { jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view } from "@cf/view";
import { IndexPage } from "./indexPage.js";
import { GoContext, HostedContext } from "./page.js";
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
    const snapshot = useView();
    const [own, setOwn] = useState(null);
    const hosted = !!snapshot?.inHostTab;
    const go = useCallback((to) => {
        if (!hosted)
            setOwn(to);
        else if (to.workspace)
            void view.invoke("workspace.open", { workspace: to.workspace });
        else
            void view.invoke("project.open", to.project ? { project: to.project } : {});
    }, [hosted]);
    // The row asked for goes once the page's cursor is on it, so that it can be asked for again.
    const revealed = useCallback(() => view.setLocation?.({ worktree: null }), []);
    if (!snapshot)
        return null;
    const { projectId, workspaceId } = snapshot.model ?? {};
    const given = projectId ? { project: projectId } : workspaceId ? { workspace: workspaceId } : {};
    const at = hosted || !own ? given : own;
    const reveal = hosted ? (snapshot.location?.worktree ?? "") : "";
    // Each page keys on what it shows: everything of the one before goes with it.
    return (_jsx(GoContext.Provider, { value: go, children: _jsx(HostedContext.Provider, { value: hosted, children: at.project ? (_jsx(ProjectPage, { id: at.project, reveal: reveal, onRevealed: revealed }, `p:${at.project}`)) : at.workspace ? (_jsx(WorkspacePage, { id: at.workspace }, `w:${at.workspace}`)) : (_jsx(IndexPage, {})) }) }));
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
