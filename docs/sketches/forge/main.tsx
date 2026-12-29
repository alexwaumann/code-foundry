import { useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { themes } from "@/themes";
import "@/index.css";
import "@/components/thread/thread.css";
import "@/ember/components/ember-journal.css";
import { TooltipProvider } from "@/components/ui/tooltip";
import { EmberAir } from "@/ember/components/place/EmberAir";

import { LegacySidebar, Sidebar, TopBar } from "./shell";
import { Conversation } from "./conversation";
import { Board } from "./work";
import { Dialogs } from "./dialogs";
import { Reference } from "./reference";
import { get, set, sheet, useDemo } from "./demo";
import { thread } from "./model";
import "./forge.css";

function App() {
  const { page, theme, model, modal, message } = useDemo();
  const legacy = page.view === "legacy";
  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", theme === "dark");
    root.classList.toggle("light", theme === "light");
    root.style.colorScheme = theme;
    const chosen = themes.find((t) => t.id === "github-" + theme)!;
    for (const [key, value] of Object.entries(chosen.slots)) root.style.setProperty(key, value);
  }, [theme]);
  useEffect(() => {
    function key(e: KeyboardEvent) {
      if (e.defaultPrevented || e.isComposing || get().modal) return;
      if (e.key === "Escape" && get().drawer) set({ drawer: false });
      if (e.metaKey || e.ctrlKey) {
        if (e.key.toLowerCase() === "k") {
          e.preventDefault();
          sheet("palette");
        }
        if (e.key.toLowerCase() === "n") {
          e.preventDefault();
          sheet("new");
        }
      }
    }
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  return (
    <TooltipProvider>
      <div className="app">
        <TopBar />
        <div className="stage">
          {page.view === "design" ? (
            <Reference />
          ) : (
            <>
              {legacy ? <LegacySidebar /> : <Sidebar />}
              <main className="window-pane">
                {page.view === "thread" || legacy ? (
                  <Conversation key={page.id} t={thread(model, page.id)} legacy={legacy} />
                ) : (
                  <Board key={page.view + page.id} />
                )}
              </main>
            </>
          )}
        </div>
        {message && !modal && (
          <div role="status" className="notice">
            {message}
          </div>
        )}
      </div>
      {modal && <Dialogs key={modal.action + modal.id} modal={modal} />}
      <EmberAir />
    </TooltipProvider>
  );
}
createRoot(document.getElementById("root")!).render(<App />);
