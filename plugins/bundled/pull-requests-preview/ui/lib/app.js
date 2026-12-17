import { jsx as _jsx } from "react/jsx-runtime";
import { createRoot } from "react-dom/client";
import { useView } from "@cf/view";
import { Queue } from "./queue.js";
import { Review } from "./review.js";
function App() {
    const snapshot = useView();
    if (!snapshot)
        return null;
    const { repo, number } = snapshot.model ?? {};
    const hosted = !!snapshot.inHostTab;
    // One document shows one pull request after another in a pane: everything of the one before
    // goes with its instance, and a new one draws its loading state at once.
    return repo && number
        ? _jsx(Review, { prTarget: { repo, number }, hosted: hosted }, snapshot.instance)
        : _jsx(Queue, { hosted: hosted });
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
