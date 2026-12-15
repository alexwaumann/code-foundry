import { createRoot } from "react-dom/client";
import { GitCompare } from "@cf/icons";
import { useView, type DiffLocation, type ViewContext } from "@cf/view";
import { Checkout } from "./checkout.js";
import { PullRequest } from "./pullRequest.js";
import { State } from "./states.js";

// The app may give this page another checkout or pull request while it is up. Another instance is
// another one, and the key drops all that belongs to the one before. Where the reader is comes
// back with it: the app keeps that with the tab.
function App() {
  const view = useView<ViewContext, Partial<DiffLocation>>();
  if (!view) return null;
  const { instance, location, model: { repo, number, projectId, worktreePath, ...rest } } = view;
  if (repo && number) return <PullRequest key={instance} target={{ repo, number }} threadId={rest.threadId} given={location as DiffLocation | null | undefined} />;
  if (projectId && worktreePath) return <Checkout key={instance} model={{ ...rest, projectId, worktreePath }} given={location} />;
  return <State icon={GitCompare} title="No checkout" detail="There are no changes to list." />;
}

createRoot(document.getElementById("app")!).render(<App />);
