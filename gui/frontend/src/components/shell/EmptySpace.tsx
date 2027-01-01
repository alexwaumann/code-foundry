import { useEffect } from "react";
import { Composer } from "@/components/compose/Composer";
import { heldByModal } from "@/lib/modalFocus";
import { takeFocusRequest, useShellViewStore } from "@/stores/shellView";
import { useUiStore } from "@/stores/ui";

/**
 * A space with no pane (a new space, the first load, the last tab closed) shows the home
 * composer filling the content area, drawn as one pane. Sending from it opens the thread's
 * tab in a new pane in its place (stores/selectionBridge.ts). A request for the keyboard to go
 * into the space's focused pane (paneId "": a dialog closed with nothing left to go back to, a
 * space shown) goes into its prompt.
 */
export function EmptySpace() {
  const request = useShellViewStore((s) => (s.focusRequest.paneId === "" ? s.focusRequest.seq : 0));
  useEffect(() => {
    if (!takeFocusRequest(request, "open")) return;
    // A dialog that opened after the request keeps the keyboard.
    if (heldByModal(document.activeElement, null)) return;
    useUiStore.getState().focusComposer();
  }, [request]);
  return (
    <main className="absolute inset-0 flex min-h-0 min-w-0 flex-col overflow-hidden rounded-pane border border-cf-divider bg-cf-surface shadow-xs" data-testid="shell-empty-space">
      <Composer key="home:" projectId="" noProject />
    </main>
  );
}
