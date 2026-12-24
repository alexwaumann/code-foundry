import type * as React from "react"

/**
 * On a menu's content: an item of it was picked and moved the keyboard somewhere else (a new
 * pane's composer), where it stays while the menu animates out. Set by the menu that knows, or
 * by a field that a menu opens and that ends when it loses the keyboard (the sidebar's rename).
 */
export const MENU_FOCUS_MOVED = "data-menu-focus-moved"

/**
 * A menu item's pointerleave while its menu animates out under a dialog, or after a pick
 * that moved the keyboard (MENU_FOCUS_MOVED), does nothing.
 *
 * Radix focuses the menu's content when the pointer leaves an item. An item that opens a
 * dialog (Save as workspace, Snooze › Pick a date) puts the dialog's overlay under the pointer,
 * and the pointer then "leaves" the item while the menu is still fading out. Radix moves focus
 * from the dialog's field to the closing menu, which then unmounts and leaves focus on the body.
 * The same when the pick changes the layout under the pointer (New thread beside splits the
 * pane and the menu follows its trigger): the new composer loses the keyboard to the closing
 * menu. Calling preventDefault skips Radix's handler (composeEventHandlers checks it). Only
 * in those two cases: a menu reopened during its fade (PrMenu after Ask) relies on that focus,
 * so its Escape closes the menu and not the composer the item opened.
 */
export function itemLeaveWhileClosing<E extends HTMLElement>(
  onPointerLeave?: React.PointerEventHandler<E>,
): React.PointerEventHandler<E> {
  return (e) => {
    onPointerLeave?.(e)
    const closing = e.currentTarget.closest('[role="menu"]')?.getAttribute("data-state") === "closed"
    if (closing && document.querySelector(`[role="dialog"], [${MENU_FOCUS_MOVED}]`)) e.preventDefault()
  }
}
