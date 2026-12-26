import { jsx as _jsx } from "react/jsx-runtime";
import { useCallback, useState } from "react";
import { createRoot } from "react-dom/client";
import { useView, view } from "@cf/view";
import { IndexPage } from "./indexPage.js";
import { GoContext } from "./page.js";
import { ProjectPage } from "./projectPage.js";
import { WorkspacePage } from "./workspacePage.js";
/**
 * The Projects pages: the index, a project's and a workspace's. In the app's Projects tab the tab's
 * location says which, and moving changes it, so that the tab and project.open agree; in a tab of
 * the plugin's own the page keeps it itself.
 */
function App() {
    const snapshot = useView();
    const [own, setOwn] = useState({});
    const hosted = !!snapshot?.inHostTab;
    const go = useCallback((to) => {
        if (hosted)
            view.setLocation?.({ project: to.project ?? null, workspace: to.workspace ?? null });
        else
            setOwn(to);
    }, [hosted]);
    // The row asked for goes once the page's cursor is on it, so that it can be asked for again.
    const revealed = useCallback(() => view.setLocation?.({ worktree: null }), []);
    if (!snapshot)
        return null;
    const at = hosted ? (snapshot.location ?? {}) : own;
    // Each page keys on what it shows: everything of the one before goes with it.
    return (_jsx(GoContext.Provider, { value: go, children: at.project ? (_jsx(ProjectPage, { id: at.project, reveal: at.worktree ?? "", onRevealed: revealed }, `p:${at.project}`)) : at.workspace ? (_jsx(WorkspacePage, { id: at.workspace }, `w:${at.workspace}`)) : (_jsx(IndexPage, {})) }));
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
