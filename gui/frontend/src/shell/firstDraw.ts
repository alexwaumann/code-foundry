/**
 * The window's first draw. The shell draws (stores/shellView.ts `mode`) from the moment the daemon's
 * layout arrived, set here where the layout changes rather than from a view's effect, so keys and
 * commands reading shellDrawn() see it in the same tick. Nothing takes the drawn shell away again.
 */
import { useLayoutStore } from "@/stores/layout";
import { requestPaneFocus, setShellMode, shellDrawn, useShellViewStore } from "@/stores/shellView";

function drawOnceLoaded(): void {
  if (shellDrawn() || !useLayoutStore.getState().loaded) return;
  setShellMode("shell");
  focusPaneAtStart();
}

/**
 * As the shell first draws (a launch, a reload), the keyboard goes into the current space's
 * focused pane, as it would after a key moved the focus there; the pane serves the request as it
 * mounts. Not when something has the keyboard already (an input, a dialog over the window: the
 * update dialog, the palette), when an earlier request is waiting (a focus intent from the CLI),
 * or when the space has no pane (its composer takes the keyboard itself).
 */
function focusPaneAtStart(): void {
  const l = useLayoutStore.getState();
  const paneId = l.spaces[l.currentSpaceId]?.focus ?? "";
  if (paneId === "" || useShellViewStore.getState().focusRequest.seq > 0) return;
  const active = document.activeElement;
  if (active !== null && active !== document.body) return;
  if (document.querySelector('[role="dialog"][data-state="open"], [role="alertdialog"][data-state="open"]')) return;
  requestPaneFocus(paneId);
}

useLayoutStore.subscribe(drawOnceLoaded);
