import { createRoot } from "react-dom/client";
import { useView } from "@cf/view";
import { Queue } from "./queue.js";
import { Review } from "./review.js";

function App() {
  const snapshot = useView();
  if (!snapshot) return null;
  const { repo, number } = snapshot.model ?? {};
  const hosted = !!snapshot.inHostTab;
  return repo && number
    ? <Review key={repo + "#" + number} prTarget={{ repo, number }} hosted={hosted} />
    : <Queue hosted={hosted} />;
}

createRoot(document.getElementById("app")!).render(<App />);
