import { useState, useSyncExternalStore } from "react";

type JumpState = "hidden" | "away" | "reply";

/** A lightweight place within this mounted list. Null follows new messages. */
export type TimelinePosition = { key: string; offset: number } | null;

/**
 * What a thread's timeline tells the row above its composer (ComposerRow,
 * docs/notes/composer-row-pill.md): whether the list is scrolled away from its bottom, how to
 * jump back there, and the live turn's message (the turn header's `since`, for the elapsed
 * time). One per thread view, made by the view and handed to both; a value only, so the view
 * itself does not re-render when the list scrolls.
 */
export class TimelineBridge {
  navigation?: {
    capture(): TimelinePosition;
    restore(position: TimelinePosition): boolean;
  } | undefined;
  private jumpState: JumpState = "hidden";
  private since = "";
  private jumpTo: (() => void) | null = null;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => {
      this.listeners.delete(fn);
    };
  };

  private emit(): void {
    for (const fn of this.listeners) fn();
  }

  /** The list is away from its bottom (the Jump to bottom segment shows). */
  setAway(away: boolean): void {
    if (away === (this.jumpState !== "hidden")) return;
    this.jumpState = away ? "away" : "hidden";
    this.emit();
  }

  /** Coalesce until this view reaches the bottom, independently of other views of the thread. */
  replyBelow(): void {
    if (this.jumpState !== "away") return;
    this.jumpState = "reply";
    this.emit();
  }

  getJumpState = (): JumpState => this.jumpState;

  /** The live turn header's message id ("" when no turn runs or it has none). */
  setSince(id: string): void {
    if (id === this.since) return;
    this.since = id;
    this.emit();
  }

  getSince = (): string => this.since;

  /** The list's own jump (pin and scroll to the end); null when it unmounts. */
  setJump(fn: (() => void) | null): void {
    this.jumpTo = fn;
  }

  jump(): void {
    this.jumpTo?.();
  }
}

/** A bridge for the life of the calling view. */
export function useTimelineBridge(): TimelineBridge {
  const [bridge] = useState(() => new TimelineBridge());
  return bridge;
}

export function useBridgeJump(bridge: TimelineBridge): JumpState {
  return useSyncExternalStore(bridge.subscribe, bridge.getJumpState);
}

export function useBridgeSince(bridge: TimelineBridge): string {
  return useSyncExternalStore(bridge.subscribe, bridge.getSince);
}
