import { jsx as _jsx } from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { GitCompare } from "@cf/icons";
import { useView } from "@cf/view";
import { Checkout } from "./checkout.js";
import { PullRequest } from "./pullRequest.js";
import { State } from "./states.js";
// The app may give this page another checkout or pull request while it is up. Another instance is
// another one, and the key drops all that belongs to the one before. Where the reader is comes
// back with it: the app keeps that with the tab.
function App() {
    const view = useView();
    if (!view)
        return null;
    const { instance, location, model: { repo, number, projectId, worktreePath, ...rest } } = view;
    if (repo && number)
        return _jsx(PullRequest, { target: { repo, number }, threadId: rest.threadId, given: location }, instance);
    if (projectId && worktreePath)
        return _jsx(Checkout, { model: { ...rest, projectId, worktreePath }, given: location }, instance);
    return _jsx(State, { icon: GitCompare, title: "No checkout", detail: "There are no changes to list." });
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
