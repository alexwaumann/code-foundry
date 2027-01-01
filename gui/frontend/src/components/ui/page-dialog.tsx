import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { DialogRootContext, useDialogRoot, type DialogOptions } from "@/lib/dialogFrame"
import type { DialogCancelReason } from "@/lib/dialogResult"

/**
 * `Dialog` of @cf/ui, a plugin page's: `open` and `onOpenChange`, or uncontrolled with a DialogTrigger
 * inside. Every close goes one way, as the app's own dialogs' do (lib/dialogFrame.ts newDialogCloser):
 * a request with its reason, a step's way back for Escape, the option for that reason, onBeforeClose,
 * then onOpenChange(false, reason). A page that keeps `open` refuses it. Its content is the page's own,
 * over the whole app (pagelib/dialog.tsx); Radix's root under it is for the frame's DialogTrigger,
 * DialogClose and DialogTitle. The app's own dialogs use components/ui/dialog.tsx.
 */
function Dialog({ open, defaultOpen = false, onOpenChange, children, ...options }: DialogOptions & {
  open?: boolean
  defaultOpen?: boolean
  /** Opened by its DialogTrigger, or closed, saying why: cancel, close, escape, outside, owner-gone (its page left the screen) or aborted. */
  onOpenChange?: (open: boolean, reason?: DialogCancelReason) => void
  children: React.ReactNode
}) {
  const [own, setOwn] = React.useState(defaultOpen)
  const shown = open ?? own
  const root = useDialogRoot(shown, options, (reason) => {
    if (open === undefined) setOwn(false)
    onOpenChange?.(false, reason)
  })
  return (
    <DialogRootContext.Provider value={root}>
      {/* Not modal: Radix's modal parts (the focus trap, its guards, the scroll lock, aria-hiding) act on
          the page's document, not the dialog's window, and its trap takes the keyboard from a field as a
          node in the dialog goes. Its Content is the dismissable layer only (pagelib/dialog.tsx). */}
      <DialogPrimitive.Root
        modal={false}
        open={shown}
        onOpenChange={(next) => {
          if (!next) {
            root.request("close")
            return
          }
          if (open === undefined) setOwn(true)
          onOpenChange?.(true)
        }}
      >
        {children}
      </DialogPrimitive.Root>
    </DialogRootContext.Provider>
  )
}

export { Dialog }
