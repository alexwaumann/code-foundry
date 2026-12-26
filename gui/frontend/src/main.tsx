import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import { App } from "./App";
import { ErrorBoundary } from "./components/error/ErrorBoundary";
import { AppError } from "./components/error/fallbacks";
import { loadBundledFont } from "./terminal/fonts";
import { offerBrowserPageViews } from "./components/page/pagePort";
import { startSpare } from "./components/page/spareDocument";
import { startAhead } from "./components/page/packageAhead";

if (import.meta.env.DEV) {
  // e2e specs reach the app's stores through this (src/devModules.ts); loaded on first use.
  window.__cfModule = (path) => import("./devModules").then((m) => m.devModule(path));
}
await offerBrowserPageViews();
startSpare();
startAhead();

const root = document.getElementById("root");
if (!root) throw new Error("missing #root");
// xterm measures cells when a terminal opens, so let the bundled font load first. Bounded
// by a timeout and never rejects; a late load is handled by the renderer re-measuring.
void loadBundledFont().then(() => {
  createRoot(root).render(
    <StrictMode>
      {/* Anything that escapes the inner boundaries (rows, tabs, panes) shows
          the error and a Reload button instead of a blank window. */}
      <ErrorBoundary label="app" fallback={AppError}>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
});
