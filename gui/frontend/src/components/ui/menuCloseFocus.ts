/**
 * A menu that closes in a document that has lost the keyboard focuses nothing there. Radix focuses
 * as a menu fades out: its content when the pointer leaves an item, an item the pointer moves over,
 * and its trigger once it has gone. In a page under one of the app's dialogs (pr.comment's, opened
 * from the page's ⋯ menu), a focus() takes the keyboard back from the dialog: the window refuses it,
 * but only once the app's view has let it go (cfMayTakeKeyboard in pageview_darwin.m), and the
 * browser gives it back a task later (browserPageViews.ts). Keys typed in between were lost.
 *
 * The page's document stops having the focus as the app takes it, in the window and in the
 * browser; the host's word of it (KEYBOARD_LEFT, popover.tsx) comes later, after the page may
 * have focused already. Switching to another app also takes the focus: the trigger then takes it
 * once the window is back, as it would have.
 */

import type { FocusEvent } from "react"
import { menuClosed, menuFocused } from "@/shell/menuReturn"

/** Whether the keyboard is elsewhere than this document: a closing menu focuses nothing in it then. */
export function keyboardAway(): boolean {
  return !document.hasFocus()
}

/**
 * A menu's onCloseAutoFocus: with the keyboard elsewhere, its trigger takes the focus once the
 * keyboard is back in this document, and only if nothing there has it by then. With the keyboard
 * here, shell/menuReturn.ts decides.
 */
export function closeFocusWhileAway(onCloseAutoFocus?: (e: Event) => void): (e: Event) => void {
  return (e) => {
    onCloseAutoFocus?.(e)
    if (!keyboardAway()) {
      // Back where the user was, or left where the pick put it (shell/menuReturn.ts).
      if (e.target instanceof Element && menuClosed(e.target, e.defaultPrevented)) e.preventDefault()
      return
    }
    if (e.defaultPrevented) return
    e.preventDefault()
    // Radix names a dropdown's trigger on its content; a context menu has none to go back to.
    const id = e.target instanceof Element ? e.target.getAttribute("aria-labelledby") : null
    const trigger = id ? document.getElementById(id) : null
    if (!trigger) return
    window.addEventListener(
      "focus",
      () => {
        if (document.activeElement === document.body && trigger.isConnected) trigger.focus({ preventScroll: true })
      },
      { once: true }
    )
  }
}

/** A menu's onFocusCapture: notes what had the keyboard as it opens, for menuClosed (shell/menuReturn.ts). */
export function openFocusNoted<E extends Element>(onFocusCapture?: (e: FocusEvent<E>) => void): (e: FocusEvent<E>) => void {
  return (e) => {
    menuFocused(e.currentTarget, e.relatedTarget instanceof Element ? e.relatedTarget : null)
    onFocusCapture?.(e)
  }
}
