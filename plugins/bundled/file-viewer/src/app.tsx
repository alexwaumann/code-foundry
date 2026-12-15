import { createRoot } from "react-dom/client";
import { TooltipProvider } from "@cf/ui";
import { useView } from "@cf/view";
import { Viewer } from "./viewer.js";

// The app may give this page another file while it is up. Another instance is another file, and
// the key drops all that belongs to the one before. What outlives it is in the reader's shared
// choices, or in a draft, which the app keeps with the file.
function App() {
  const view = useView();
  if (!view?.model.path) return null;
  return <TooltipProvider><Viewer key={view.instance} model={view.model} path={view.model.path} location={view.location ?? null} /></TooltipProvider>;
}

createRoot(document.getElementById("app")!).render(<App />);
