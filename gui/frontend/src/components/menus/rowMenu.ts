import { createContext, type ComponentType } from "react";
import type { OverflowItem } from "./OverflowMenu";

/* What a Projects page row's right-click menu (RowContextMenu.tsx) and its parts share. */

/**
 * A richer entry of a row's right-click menu than a text item, named by `kind` and drawn by
 * the part registered for it (`parts`): a checkout's Open thread and Run action submenus and
 * its split Open in Finder item (CheckoutMenuParts.tsx). The menus that use them list their
 * parts, so this file knows none of them.
 */
export interface RowMenuPart {
  kind: string;
  testId: string;
}

/** One entry of a row's right-click menu: a text item, a separator, or a part. */
export type RowMenuEntry<P extends RowMenuPart = never> = OverflowItem | P;

/** The component drawing each kind of part, given its entry. */
export type RowMenuParts<P extends RowMenuPart> = { readonly [K in P["kind"]]: ComponentType<{ entry: Extract<P, { kind: K }> }> };

/**
 * How a part's item runs what it does: `pick` records it, to run once the menu has closed
 * (an item Radix selects closes the menu itself); `close` closes the menu from an element
 * that is not a Radix item (a split item's own half), then runs it.
 */
export interface RowMenuPick {
  pick: (run: () => void) => void;
  close: (run: () => void, from: HTMLElement) => void;
}

export const RowMenuPickContext = createContext<RowMenuPick>({ pick: () => undefined, close: () => undefined });

/**
 * Closes a Radix menu from inside it without a Radix item: its dismissable layer listens for
 * Escape on the document (capture), and the content's own key handler keeps the key from the
 * page. A submenu still open would take it instead: the split item closes its own first.
 */
export function dismissFrom(el: HTMLElement): void {
  el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
}

