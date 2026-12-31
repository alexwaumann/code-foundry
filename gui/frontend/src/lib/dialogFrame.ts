/**
 * What the dialog frame's parts (components/ui/dialog-frame.tsx) share with the DialogContent that holds
 * them (components/ui/dialog.tsx): its steps' ways back, whether its main and destructive buttons take a
 * press yet, and its keys. Apart from both, so that another dialog can hold the same parts with the
 * same keys.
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
  ;(field ?? root.closest<HTMLElement>("[data-slot=dialog-content]") ?? root).focus({ preventScroll: true })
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
