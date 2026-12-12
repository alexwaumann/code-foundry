import { create } from "zustand";
import { spaceOfThread, useLayoutStore, type LayoutState } from "@/stores/layout";
import type { SpaceCommand } from "@/shell/spaces";

type Cue = { space: string; phase: "pending" | "received" };
const useCue = create<Cue | null>(() => null);
let clear: (() => void) | undefined;

export function useSpaceDropCue(space: string): Cue["phase"] | null {
  return useCue((cue) => cue?.space === space ? cue.phase : null);
}

/** A second drag (or Escape) supersedes feedback, never the move itself. */
export function clearSpaceDropCue(): void {
  clear?.();
}

/** afterRev also returns on timeout. Confirm the actual destination, including
 * every member of a group, before acknowledging a background move. */
export function landed(s: LayoutState, command: SpaceCommand, rev: number): boolean {
  const { space, tab, pane, id, ids } = command.args;
  if (!space || !s.spaces[space] || !rev || s.rev < rev) return false;
  if (command.name === "tab.move" && tab) return s.panes[s.tabs[tab]?.paneId ?? ""]?.spaceId === space;
  if (command.name === "pane.move" && pane) return s.panes[pane]?.spaceId === space;
  if (command.name !== "thread.space.move") return false;
  return (ids ?? id ?? "").split(",").every((t) => !!t && spaceOfThread(s, t) === space);
}

/** Drag state ends on release. This cue outlives it until the command
 * settles. Only its own completion can turn the outline into an icon tint. */
export function beginSpaceDrop(space: string): (success: boolean) => void {
  clearSpaceDropCue();
  const source = useLayoutStore.getState().currentSpaceId;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = (e: KeyboardEvent) => {
    if (e.key === "Escape") finish();
  };
  const off = useLayoutStore.subscribe((s) => {
    if (!s.spaces[space] || s.currentSpaceId !== source) finish();
  });
  function finish() {
    clearTimeout(timer);
    document.removeEventListener("keydown", cancel, true);
    off();
    clear = undefined;
    useCue.setState(null, true);
  }
  clear = finish;
  document.addEventListener("keydown", cancel, true);
  useCue.setState({ space, phase: "pending" }, true);
  return (success) => {
    if (clear !== finish) return;
    if (!success) {
      finish();
      return;
    }
    useCue.setState({ space, phase: "received" }, true);
    timer = setTimeout(finish, 350);
  };
}
