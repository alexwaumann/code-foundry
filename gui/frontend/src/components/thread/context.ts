import { createContext, useContext, type ReactNode } from "react";
import type { SentMessage } from "@/lib/failedPrompt";
import type { PathPlaceSource } from "@/lib/pathChips";

/** The thread a timeline row belongs to, and its worktree (paths inside it are shown relative). */
export interface ThreadCtx {
  threadId: string;
  cwd: string;
  /** A structured message may have its own editor for canceled or failed sends. */
  recoverMessage?: (message: SentMessage) => (() => void) | undefined;
  /** Optional action beside Copy on a delivered prompt, supplied by its conversation. */
  promptAction?: (id: string, text: string) => ReactNode;
}

export const ThreadContext = createContext<ThreadCtx>({ threadId: "", cwd: "" });

export function useThreadCtx(): ThreadCtx {
  return useContext(ThreadContext);
}

/**
 * Keeps a timeline row where it is on screen across the next change of rows (Timeline):
 * a header calls it with its row key before it folds or unfolds its turn. A no-op outside
 * a Timeline.
 */
export const KeepRowContext = createContext<(rowKey: string) => void>(() => undefined);

/**
 * Holds an element's top where it is on screen while it resizes (lib/timelineHold.ts): a page
 * card calls it with itself just before it takes a new height its frame asked for while the
 * pointer or focus is in that frame, so the card does not slide under the pointer as the
 * timeline follows its bottom (docs/notes/page-library-fixes-b.md). A no-op outside a Timeline.
 */
export const HoldTopContext = createContext<(el: HTMLElement) => void>(() => undefined);

/**
 * Runs a click's change to a long message's fold (MessageFold) with an element's top kept
 * where it is on screen, in the same frame: no flash of the row at its new height. The list
 * then follows the bottom only if the bottom still shows, and keeps no spacer (a message
 * folded at the list's end settles over the composer). Outside a Timeline: just the change.
 */
export const FoldInPlaceContext = createContext<(el: HTMLElement, change: () => void) => void>((_el, change) => {
  change();
});

/**
 * Where path chips (PathChip) resolve relative paths, when not the enclosing thread's: the
 * File tab's rendered markdown provides its tab's project and base (the thread checkout the
 * tab was opened from); Ember's chat a function that resolves only absolute paths under a
 * project (a refused path stays plain code). Null: the thread's (ThreadContext's cwd and
 * its project).
 */
export const PathPlaceContext = createContext<PathPlaceSource | null>(null);

/**
 * What renders a finished text item's markdown in a text row (TextRow), when a chat has
 * its own: Ember's splits out its task links as pointer lines. Null: ThreadMarkdown.
 */
export const TextMarkdownContext = createContext<((text: string) => ReactNode) | null>(null);

/**
 * The scope of the page modal of the pane body a row is in (InlineHtml PaneOverlay): the
 * thread's id in its body and Ember's, `<thread>/<run>` in a subagent view. A card's Expand
 * opens the page there, and the card drops its frame while that modal shows its file. Null
 * outside such a body: no Expand.
 */
export const PaneOverlayContext = createContext<string | null>(null);

/**
 * The row key of the worker card whose title line the thread's list draws itself as the
 * pinned line (WorkerPin.tsx, docs/notes/worker-card-under-header.md): that line lies
 * exactly over the card's own title in the flow, so the card leaves its own empty
 * (visibility only: nothing moves) and the title shows once. "" for none.
 */
export const PinnedCardContext = createContext("");
