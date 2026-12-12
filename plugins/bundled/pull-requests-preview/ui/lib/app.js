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
    return repo && number
        ? _jsx(Review, { prTarget: { repo, number }, hosted: hosted }, repo + "#" + number)
        : _jsx(Queue, { hosted: hosted });
}
createRoot(document.getElementById("app")).render(_jsx(App, {}));
