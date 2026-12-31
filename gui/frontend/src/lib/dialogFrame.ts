/**
 * What the dialog frame's parts (components/ui/dialog-frame.tsx) share with the dialog that holds them:
 * the app's DialogContent (components/ui/dialog.tsx), or a plugin page's, drawn in a window of its own
 * over the app (pagelib/dialog.tsx). Both provide FrameContext and ArmedContext around them, and keep
 * the same keys with frameKeys, focusFirstField and dialogStepBack. Apart from both, so that the page
 * library's declarations reach the parts without the app's Dialog, which has the page's name
 * (scripts/pluginTypes.ts).
 */
import * as React from "react"

/** The steps of a framed dialog that can go back (DialogStep `onBack`), for Escape. */
export interface Frame {
  readonly backs: Set<{ shown: () => boolean; back: () => void }>
}

export function newDialogFrame(): Frame {
  return { backs: new Set() }
}

/** Takes the way back of the step that shows, for Escape: false when it has none, and Escape closes. */
export function dialogStepBack(frame: Frame): boolean {
  const step = [...frame.backs].find((s) => s.shown())
  if (!step) return false
  step.back()
  return true
}

export const FrameContext = React.createContext<Frame | null>(null)

/** Whether a guarded dialog's main and destructive buttons take a press yet (always, unguarded). */
export const ArmedContext = React.createContext(true)

/** What takes the keyboard when a framed dialog or a step opens: a field to type in, or one marked `data-dialog-focus`. */
const FIELD =
  'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]), textarea, select, [contenteditable="true"], [data-dialog-focus]'

/** Focuses the first field in `root` that shows, otherwise the dialog itself: never a button. */
export function focusFirstField(root: HTMLElement): void {
  const field = [...root.querySelectorAll<HTMLElement>(FIELD)].find((el) => !el.closest("[inert]") && !(el as HTMLInputElement).disabled)
  const target = field ?? root.closest<HTMLElement>("[data-slot=dialog-content]") ?? root
  const seen = { focusin: false }
  const mark = () => {
    seen.focusin = true
  }
  document.addEventListener("focusin", mark, true)
  target.focus({ preventScroll: true })
  document.removeEventListener("focusin", mark, true)
  // WebKit sends no focusin when a date or time input takes the keyboard (the snooze dialog's
  // time). Radix's trap learns from focusin where the keyboard is in the dialog, and without it
  // leaves the keyboard outside when something there takes it: a menu that closes as its item
  // opens the dialog hands the keyboard back to its trigger a moment later.
  if (!seen.focusin && document.activeElement === target) target.dispatchEvent(new FocusEvent("focusin", { bubbles: true }))
}

/** The frame's keys (DialogContent `width`): ⌘Enter presses the main button that shows, plain Enter nothing. */
export function frameKeys(e: React.KeyboardEvent<HTMLElement>): void {
  if (e.key !== "Enter" || e.nativeEvent.isComposing) return
  if (e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
    e.preventDefault()
    if (e.repeat) return
    const main = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-dialog-main]")].find((b) => !b.closest("[inert]"))
    if (main && !main.disabled) main.click()
    return
  }
  // A field's Enter does not send its form. A button's Enter is the button's own, and a list's or
  // picker's handled its row before it got here.
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) e.preventDefault()
}

/**
 * Whether a key is the frame's to handle: one nothing inside took, and also ⌘Enter on a radio (an
 * action's icon tiles). Radix's radio items take every Enter's default, as the pattern has Enter do
 * nothing there, so the frame would not see the main button's chord: it is the frame's all the same.
 */
export function frameTakes(e: React.KeyboardEvent<HTMLElement>): boolean {
  if (!e.defaultPrevented) return true
  return e.key === "Enter" && e.metaKey && e.target instanceof HTMLElement && e.target.getAttribute("role") === "radio"
}

/** Why a page's dialog closes: the user's Escape, a press outside, its Close; or it went (its page left the screen). */
export type DialogCloseReason = "escape" | "outside" | "close" | "gone"

/** A page's dialog (components/ui/page-dialog.tsx) to its content (pagelib/dialog.tsx): whether it is open, and the way to ask. */
export interface DialogRoot {
  open: boolean
  change: (open: boolean, reason?: DialogCloseReason) => void
}
export const DialogRootContext = React.createContext<DialogRoot | null>(null)
