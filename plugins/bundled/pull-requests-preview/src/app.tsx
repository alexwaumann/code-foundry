import { createRoot } from "react-dom/client";
import { useView } from "@cf/view";
import { Queue } from "./queue.js";
import { Review } from "./review.js";

function App() {
  const snapshot = useView();
  if (!snapshot) return null;
  const { repo, number } = snapshot.model ?? {};
  const hosted = !!snapshot.inHostTab;
  // One document shows one pull request after another in a pane: everything of the one before
  // goes with its instance, and a new one draws its loading state at once.
  return repo && number
    ? <Review key={snapshot.instance} prTarget={{ repo, number }} hosted={hosted} />
    : <Queue hosted={hosted} />;
}

createRoot(document.getElementById("app")!).render(<App />);
