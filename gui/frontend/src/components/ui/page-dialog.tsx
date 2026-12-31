import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { DialogRootContext, type DialogCloseReason } from "@/lib/dialogFrame"

/**
 * `Dialog` of @cf/ui, a plugin page's: `open` and `onOpenChange`, or uncontrolled with a DialogTrigger
 * inside. Every close the user asks for goes through onOpenChange(false, reason), and a page that keeps
 * `open` refuses it. Its content is the page's own, over the whole app (pagelib/dialog.tsx); Radix's
 * root under it is for the frame's DialogTrigger, DialogClose and DialogTitle. The app's own dialogs
 * use components/ui/dialog.tsx.
 */
function Dialog({ open, defaultOpen = false, onOpenChange, children }: {
  open?: boolean
  defaultOpen?: boolean
  onOpenChange?: (open: boolean, reason?: DialogCloseReason) => void
  children: React.ReactNode
}) {
  const [own, setOwn] = React.useState(defaultOpen)
  const shown = open ?? own
  const change = (next: boolean, reason?: DialogCloseReason) => {
    if (open === undefined) setOwn(next)
    onOpenChange?.(next, reason)
  }
  return (
    <DialogRootContext.Provider value={{ open: shown, change }}>
      <DialogPrimitive.Root open={shown} onOpenChange={(next) => { change(next, next ? undefined : "close") }}>
        {children}
      </DialogPrimitive.Root>
    </DialogRootContext.Provider>
  )
}

export { Dialog }
