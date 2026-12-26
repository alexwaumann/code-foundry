/**
 * What a surface knows of the shell pane it is drawn in. Outside a pane (a test, the shot
 * page) there is no pane: the defaults say so, and a surface behaves as it always has.
 */
import { createContext, useContext } from "react";
import { useLayoutStore } from "@/stores/layout";

export interface ShellPane {
  paneId: string;
  /** The layout tab mounted here, including when retained offscreen. */
  tabId?: string;
  /** The pane has the space's focus. */
  focused: boolean;
  /** An inactive tab retained for a warm return. It never serves focus. */
  background?: boolean;
  /**
   * The pane draws one header row for its thread in place of its strip (Threads open as Panes
   * or Single: components/shell/ThreadPaneHeader.tsx), so the thread draws no header of its own.
   */
  headed?: boolean;
}

export const ShellPaneContext = createContext<ShellPane | null>(null);

/** The shell pane around a surface; null outside the shell. */
export function useShellPane(): ShellPane | null {
  return useContext(ShellPaneContext);
}

/**
 * Whether a window-wide focus request (ui promptFocusSeq, contentFocusSeq) is this surface's to
 * serve: always outside the shell, and in it only in the focused pane, so two thread panes on
 * screen do not race for the keyboard.
 */
export function useServesFocusRequests(): boolean {
  const pane = useShellPane();
  return pane === null || pane.focused;
}

/**
 * useServesFocusRequests for code that runs outside render (a deferred focus), by the pane's id
 * (useShellPane()?.paneId ?? null): read from the layout now, since the pane may have gained or
 * lost the focus since the surface last drew. True outside the shell (null); false for a pane
 * that is gone.
 */
export function paneServesFocusNow(paneId: string | null): boolean {
  if (paneId === null) return true;
  const s = useLayoutStore.getState();
  const spaceId = s.panes[paneId]?.spaceId;
  return spaceId !== undefined && s.spaces[spaceId]?.focus === paneId;
}

/**
 * Whether the tab is the one its pane shows, read from the layout now (useShellPane()?.paneId ??
 * null, and its tabId): for code outside render, where a surface hears that a part of it went
 * without knowing whether the tab went behind another. True outside the shell (null).
 */
export function tabInFrontNow(paneId: string | null, tabId: string): boolean {
  return paneId === null || useLayoutStore.getState().panes[paneId]?.active === tabId;
}
