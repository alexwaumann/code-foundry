import { useEffect, useState } from "react";
import { startComposerDrafts } from "@/shell/composerDrafts";
import "@/shell/firstDraw";
import { startSelectionBridge } from "@/stores/selectionBridge";
import { startProjectsAskTidy } from "@/stores/projectsAsk";
import { startFocusHistory } from "@/stores/focusHistory";
import { startFileRequests } from "@/stores/fileRequestArrivals";
import { useLayoutStore } from "@/stores/layout";
import { useShellViewStore } from "@/stores/shellView";
import { escapeLeaves, fullscreenOn, leaveFullscreen, promptEscapeLeaves } from "@/shell/fullscreen";
import { NeedsPopup } from "@/components/needs/NeedsPopup";
import { PaneGrid } from "./PaneGrid";
import { NewerLayoutLine, ShellNotice } from "./ShellNotice";

/** How long the window waits for the daemon's layout before it says it is waiting. */
export const LAYOUT_WAIT_MS = 5000;

/**
 * The window shell: the current space's pane grid. It draws once the daemon's layout arrived
 * (shell/firstDraw.ts); after a wait the pane area says what it waits for (ShellNotice). There is
 * no classic fallback. While it draws, the selection bridge
 * runs: select() opens tabs and the selection follows the focused tab. Tabs, panes and the
 * sidebar's thread rows drag inside ShellDnd (App.tsx).
 */
export function Shell() {
  const loaded = useLayoutStore((s) => s.loaded);
  // Set by the stores once the layout arrived (shell/firstDraw.ts).
  const mode = useShellViewStore((s) => s.mode);
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    if (loaded) return;
    const timer = setTimeout(() => {
      setSlow(true);
    }, LAYOUT_WAIT_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [loaded]);
  useEffect(() => (mode === "shell" ? startSelectionBridge() : undefined), [mode]);
  // A row that project.open --worktree asked a Projects tab for goes once it is past (stores/projectsAsk.ts).
  useEffect(() => (mode === "shell" ? startProjectsAskTidy() : undefined), [mode]);
  // Composer drafts' text back from storage, kept there, dropped with the draft (shell/composerDrafts.ts).
  useEffect(() => (mode === "shell" ? startComposerDrafts() : undefined), [mode]);
  useEffect(() => (mode === "shell" ? startFocusHistory() : undefined), [mode]);
  // A thread's request to edit a file: the caret on its line with --focus, else behind the editor in use.
  useEffect(() => (mode === "shell" ? startFileRequests() : undefined), [mode]);
  // Escape leaves full screen when nothing before it took the key (a menu, a popover, the
  // floating composer collapsing, a terminal): this listener bubbles last, after the keymap's.
  // A prompt marks every Escape handled, so one typed there is taken first, in capture, unless
  // the prompt has a use for it (promptEscapeLeaves).
  useEffect(() => {
    if (mode !== "shell") return;
    const onKey = (e: KeyboardEvent) => {
      if (!fullscreenOn() || !escapeLeaves(e)) return;
      e.preventDefault();
      leaveFullscreen();
    };
    const onPromptKey = (e: KeyboardEvent) => {
      if (!fullscreenOn() || !promptEscapeLeaves(e)) return;
      e.preventDefault();
      e.stopPropagation();
      leaveFullscreen();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onPromptKey, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onPromptKey, true);
      leaveFullscreen();
    };
  }, [mode]);
  return (
    // The top bar (TopBar) is the gap above the panes: they start right under it.
    <div className="relative m-shell mt-0 flex min-h-0 min-w-0 flex-1 flex-col" data-testid="shell" data-shell-mode={mode}>
      {mode === "shell" && <PaneGrid />}
      {/* A newer build's layout: shown, changed in memory, not saved (ShellNotice.tsx). */}
      {mode === "shell" && <NewerLayoutLine />}
      {!loaded && slow && <ShellNotice />}
      {/* The Needs-you popup (components/needs/NeedsPopup.tsx): one per window, over everything. */}
      {mode === "shell" && <NeedsPopup />}
    </div>
  );
}
