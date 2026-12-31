import * as React from "react"
import { Popover as PopoverPrimitive } from "radix-ui"
import { cn } from "@/lib/utils"
import { usePortalContainer } from "@/lib/portalContainer"

/**
 * In a page, a popover closes when the keyboard goes elsewhere in the app: the user pressed somewhere
 * else (another tab, the sidebar, another page) or left the page's tab. In the app's document that is
 * a focus outside the popover, which closes it. It never reaches a page's document, so the page's host
 * says so instead (KEYBOARD_LEFT), which the app's own document never hears. Switching to another app
 * closes nothing, as in the app. It counts as an interaction outside, so a popover that keeps itself
 * open on one, as one with the user's own words in it does, stays open. Closed so, it does not focus
 * its trigger again: the keyboard is no longer the page's.
 */
// From the page's host into the page's window (pageHost.js, browserPageRelay.js; an HTML file's frame.js).
const KEYBOARD_LEFT = "cf-keyboard-left"

interface PageLeaving {
  open: boolean
  leave: () => void
  /** Whether this close came from the page losing the keyboard. Asked once, as it closes. */
  wasLeft: () => boolean
}

const Leaving = React.createContext<PageLeaving | null>(null)

type FocusOutside = Parameters<NonNullable<React.ComponentProps<typeof PopoverPrimitive.Content>["onFocusOutside"]>>[0]

function Popover({ open, defaultOpen, onOpenChange, ...props }: React.ComponentProps<typeof PopoverPrimitive.Root>) {
  const [own, setOwn] = React.useState(defaultOpen ?? false)
  const left = React.useRef(false)
  const shown = open ?? own
  const change = (next: boolean) => {
    if (next) left.current = false
    if (open === undefined) setOwn(next)
    onOpenChange?.(next)
  }
  const leaving: PageLeaving = {
    open: shown,
    leave: () => {
      left.current = true
      change(false)
    },
    wasLeft: () => {
      const was = left.current
      left.current = false
      return was
    },
  }
  return (
    <Leaving.Provider value={leaving}>
      <PopoverPrimitive.Root data-slot="popover" {...props} open={shown} onOpenChange={change} />
    </Leaving.Provider>
  )
}

function PopoverTrigger({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Trigger>) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

function PopoverAnchor({ ...props }: React.ComponentProps<typeof PopoverPrimitive.Anchor>) {
  return <PopoverPrimitive.Anchor data-slot="popover-anchor" {...props} />
}

function PopoverContent({ className, align = "start", sideOffset = 6, alignOffset, collisionPadding, onCloseAutoFocus, onFocusOutside, onInteractOutside, ...props }: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  const leaving = React.useContext(Leaving)
  const left = React.useEffectEvent(() => {
    // As Radix's own focus outside: its handlers may keep the popover open.
    const outside = new CustomEvent("dismissableLayer.focusOutside", { cancelable: true, detail: { originalEvent: new FocusEvent("blur") } }) as FocusOutside
    onFocusOutside?.(outside)
    onInteractOutside?.(outside)
    if (!outside.defaultPrevented) leaving?.leave()
  })
  const listens = leaving?.open === true
  React.useEffect(() => {
    if (!listens) return
    const onLeft = () => {
      left()
    }
    window.addEventListener(KEYBOARD_LEFT, onLeft)
    return () => {
      window.removeEventListener(KEYBOARD_LEFT, onLeft)
    }
  }, [listens])
  // In a page's dialog over the whole app: that dialog's document (lib/portalContainer.ts).
  const portal = usePortalContainer()
  return (
    <PopoverPrimitive.Portal container={portal}>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        alignOffset={alignOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-50 w-60 overflow-hidden rounded-lg border bg-popover text-popover-foreground shadow-lg outline-hidden data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
          className
        )}
        onFocusOutside={onFocusOutside}
        onInteractOutside={onInteractOutside}
        onCloseAutoFocus={(event) => {
          onCloseAutoFocus?.(event)
          if (leaving?.wasLeft()) event.preventDefault()
        }}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverAnchor, PopoverTrigger, PopoverContent }
