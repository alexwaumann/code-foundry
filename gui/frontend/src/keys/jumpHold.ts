/**
 * cmd held alone shows cmd+1..9's numbers on the sidebar's threads.
 *
 * The numbers show once cmd (Meta) has been held for JUMP_HOLD_MS with no other modifier and no
 * other key, so a chord (cmd+c, cmd+k, ctrl+cmd+1) never flashes them. Any other key, another
 * modifier, a pointer press (cmd+click selects rows), cmd's release, the window losing focus or
 * the page being hidden hides them at once; after a chord they wait for cmd to be pressed again.
 * In a page that has the keyboard the shell's document hears none of this, and the window says
 * it instead (cmdInPage).
 */
import { create } from "zustand";
import { topModal } from "@/lib/modalFocus";
import { useUiStore } from "@/stores/ui";

type UiState = ReturnType<typeof useUiStore.getState>;

/** How long cmd is held alone before the numbers show. */
export const JUMP_HOLD_MS = 250;

interface JumpHoldState {
  /** cmd has been held alone for JUMP_HOLD_MS and nothing has cancelled it since. */
  held: boolean;
}

export const useJumpHoldStore = create<JumpHoldState>(() => ({ held: false }));

/**
 * The part of the jump's rule the ui store holds: no palette open (any page; the project picker
 * takes cmd+1..9 for its rows, and every other page covers the sidebar) and no thread being renamed.
 */
function uiAllowsJump(ui: Pick<UiState, "palette" | "renamingThreadId">): boolean {
  return !ui.palette.open && ui.renamingThreadId === null;
}

/** Whether a modal dialog is open over the window (lib/modalFocus.ts topModal; a popover is not one). */
function modalOpen(doc: Document): boolean {
  return topModal(doc) !== null;
}

/**
 * Whether cmd+1..9 jump to the sidebar's threads, and so whether their numbers may show: one
 * rule for both, so a number on screen always means the key works and no number means it does
 * not. Not with the palette open, a thread being renamed, or a modal dialog over the window.
 * keys/bindings.ts handleKeyDown asks this before it runs a jump.
 */
export function digitsJumpToThreads(ui: Pick<UiState, "palette" | "renamingThreadId">, doc: Document = document): boolean {
  return uiAllowsJump(ui) && !modalOpen(doc);
}

/** Whether the sidebar shows cmd+1..9's numbers now. */
export function useJumpHintsOn(): boolean {
  const held = useJumpHoldStore((s) => s.held);
  const allowed = useUiStore((s) => uiAllowsJump(s));
  return held && allowed;
}

/** What the window says of cmd in a page (cmdInPage), while the listeners are installed. */
let fromPage: ((alone: boolean) => void) | null = null;

/**
 * cmd went down alone in a page that has the keyboard (`alone`), or something ended that there:
 * another key or modifier, cmd's release, a press, the window losing the keyboard. Keys in a page
 * never reach the shell's document, so the window tells (pageview_darwin.m: the "hold" packet,
 * which no page can send), and the numbers show as for cmd held in the shell.
 */
export function cmdInPage(alone: boolean): void {
  fromPage?.(alone);
}

/** Installs the cmd-hold listeners on the window (capture phase, ahead of the key handler's). */
export function installJumpHold(target: Window = window): () => void {
  const doc = target.document;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    if (useJumpHoldStore.getState().held) useJumpHoldStore.setState({ held: false });
  };
  const start = () => {
    if (timer !== null || useJumpHoldStore.getState().held) return;
    timer = setTimeout(() => {
      timer = null;
      // A dialog over the window: cmd+1..9 do not jump behind it (digitsJumpToThreads).
      if (!modalOpen(doc)) useJumpHoldStore.setState({ held: true });
    }, JUMP_HOLD_MS);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // cmd pressed alone: start the wait (a repeat of the held key changes nothing).
    if (e.key === "Meta" && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      if (!e.repeat) start();
      return;
    }
    cancel();
  };
  const own = (alone: boolean) => {
    if (alone) start();
    else cancel();
  };
  fromPage = own;
  const onKeyUp = (e: KeyboardEvent) => {
    // cmd's release; or, should it have been missed, any release without cmd.
    if (e.key === "Meta" || !e.metaKey) cancel();
  };
  // A pointer that moves without cmd: its release was missed (another app had the keyboard).
  const onPointerMove = (e: PointerEvent) => {
    if (!e.metaKey && (timer !== null || useJumpHoldStore.getState().held)) cancel();
  };
  const onVisibility = () => {
    cancel();
  };
  target.addEventListener("keydown", onKeyDown, { capture: true });
  target.addEventListener("keyup", onKeyUp, { capture: true });
  target.addEventListener("pointerdown", cancel, { capture: true });
  target.addEventListener("pointermove", onPointerMove, { capture: true });
  target.addEventListener("blur", cancel);
  doc.addEventListener("visibilitychange", onVisibility);
  return () => {
    cancel();
    if (fromPage === own) fromPage = null;
    target.removeEventListener("keydown", onKeyDown, { capture: true });
    target.removeEventListener("keyup", onKeyUp, { capture: true });
    target.removeEventListener("pointerdown", cancel, { capture: true });
    target.removeEventListener("pointermove", onPointerMove, { capture: true });
    target.removeEventListener("blur", cancel);
    doc.removeEventListener("visibilitychange", onVisibility);
  };
}
