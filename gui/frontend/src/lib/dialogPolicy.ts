/**
 * What every dialog agrees on, as data: the app's own (components/ui/dialog.tsx) and a plugin page's,
 * drawn in a window of its own over the app (pagelib/dialog.tsx). Both hosts take their defaults,
 * positions, widths, bounds and the classes of backdrop, frame and animation from here, so that a
 * dialog looks and sits the same whoever draws it. No React, no feature.
 */

/** Where it sits: its top 14% down the window, or in the middle. Centred sideways either way. */
export type DialogPosition = "upper" | "center";

/** Its width: 448 (a question, a short form), 560 (a form with more in it), 720, or the caller's own in CSS pixels. */
export type DialogWidth = "sm" | "md" | "lg" | number;

/** Its height: as tall as its content, or the caller's own in CSS pixels. */
export type DialogHeight = "auto" | number;

/** What a `Dialog` does unless it says otherwise. */
export const DIALOG_DEFAULTS = {
  position: "upper",
  dismissOnOutsideClick: true,
  dismissOnEscape: true,
  closeButton: false,
} as const satisfies { position: DialogPosition; dismissOnOutsideClick: boolean; dismissOnEscape: boolean; closeButton: boolean };

/** The named widths in CSS pixels. */
export const DIALOG_WIDTHS = { sm: 448, md: 560, lg: 720 } as const;

/** Its width in CSS pixels. */
export function dialogWidthPx(width: DialogWidth = "sm"): number {
  return typeof width === "number" ? width : DIALOG_WIDTHS[width];
}

/** How close it comes to a window edge: it shrinks with the window rather than leave it. */
const EDGE = "2rem";

/** Its place in each position. */
export const DIALOG_POSITIONS = {
  upper: "top-[14vh] left-1/2 -translate-x-1/2",
  center: "top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2",
} as const satisfies Record<DialogPosition, string>;

/**
 * A framed dialog's bounds in each position: never taller than the window less its margins, and past
 * that its content scrolls. The upper one keeps its 14% top and ends 2rem above the window's bottom.
 */
export const DIALOG_BOUNDS = {
  upper: "max-h-[calc(86vh-2rem)] overflow-y-auto overscroll-contain",
  center: "max-h-[calc(100vh-4rem)] overflow-y-auto overscroll-contain",
} as const satisfies Record<DialogPosition, string>;

/** The inline size a width and a height give, each bounded by the window. */
export function dialogBox(width: DialogWidth = "sm", height: DialogHeight = "auto"): { maxWidth: string; height?: string } {
  return {
    maxWidth: `min(${String(dialogWidthPx(width))}px, calc(100% - ${EDGE}))`,
    ...(typeof height === "number" && { height: `${String(height)}px` }),
  };
}

/**
 * Every modal's backdrop: the theme's scrim slot (a 50% dim on dark themes, 30% on light) over a 1px
 * blur, so the window under a dialog reads as behind it.
 */
export const DIALOG_BACKDROP = "fixed inset-0 z-50 bg-cf-scrim backdrop-blur-[1px]";

/** The box of every dialog: fixed over the window, its corners, border, surface and shadow. */
export const DIALOG_BOX = "fixed z-50 w-full rounded-pane border bg-cf-surface-overlay shadow-2xl outline-none";

/**
 * The frame inside the box: its padding and text colour. Its button row stays in sight at the bottom
 * while the rest scrolls under it in a window too short for all of it (sticky), on the box's surface.
 * Its shadow, in that surface, covers the box's bottom padding below it, where the scrolled text would
 * show; the box clips what passes its edge. So the row keeps its own margins and padding: where nothing
 * scrolls it lies where it did, whatever padding the content has (p-0 and a row of its own too).
 */
export const DIALOG_FRAME =
  "p-5 text-cf-text [&_[data-slot=dialog-buttons]]:sticky [&_[data-slot=dialog-buttons]]:bottom-0 [&_[data-slot=dialog-buttons]]:bg-cf-surface-overlay [&_[data-slot=dialog-buttons]]:shadow-[0_2rem_0_0_var(--cf-surface-overlay)]";

/**
 * An app-level page in a modal (Settings, Themes, Usage), in the middle: at most 1280 by 1280 and never
 * closer than 48px to a window edge, so it shrinks with the window. A flex column that clips: its body
 * lays out its own scrolling regions.
 */
export const DIALOG_SHEET = "flex h-[min(1280px,calc(100vh-96px))] w-[min(1280px,calc(100vw-96px))] max-w-none flex-col overflow-hidden";

/** An unframed dialog's width when its caller gives none: the window's less its margins. */
export const DIALOG_UNFRAMED_WIDTH = "max-w-[calc(100%-2rem)]";

/**
 * How it comes and goes, where the host animates it (the app's, by Radix's data-state): only the
 * opacity, as animating a backdrop's blur over the terminal and page frames stutters in WebKit. A page's
 * window comes on screen whole once its dialog is drawn (pagelib/dialog.tsx), and takes none.
 */
export const DIALOG_ANIMATION = {
  backdrop: "data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
  box: "data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
} as const;
