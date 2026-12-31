import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { buttonVariants } from "@/components/ui/button"
import { DialogOpenContext } from "@/lib/dialogDrawn"
import { ArmedContext, dialogStepBack, focusFirstField, FrameContext, frameKeys, frameTakes, newDialogFrame } from "@/lib/dialogFrame"
import { useArmed } from "@/lib/useArmed"
import { cn } from "@/lib/utils"
import { giveWayBack, leaveWayBack, noteWayBack, triggerOf, type WayBack } from "@/shell/keyboardReturn"

function Dialog({ open, defaultOpen, ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  // Uncontrolled, it keeps its own open state, so that its content knows it too.
  const [own, setOwn] = React.useState(defaultOpen ?? false)
  const shown = open ?? own
  return (
    <DialogOpenContext.Provider value={shown}>
      <DialogPrimitive.Root
        data-slot="dialog"
        {...props}
        open={shown}
        onOpenChange={(next) => {
          setOwn(next)
          props.onOpenChange?.(next)
        }}
      />
    </DialogOpenContext.Provider>
  )
}


function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

/**
 * Every modal's backdrop: the theme's scrim slot (a 50% dim on dark themes, 30% on light) over a
 * 1px blur, so the window under a dialog, the palette or help reads as behind it. Only the opacity
 * animates: the blur radius stays fixed, since animating backdrop-filter over the terminal canvas
 * and page frames stutters in WebKit. A dialog may pass a darker scrim (overlayClassName, the
 * attachment lightbox).
 */
function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 z-50 bg-cf-scrim backdrop-blur-[1px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
        className
      )}
      {...props}
    />
  )
}

/**
 * The sizes a dialog comes in. "default": the dialog's own width (its className, or `width`), its
 * top 14% down the window. "sheet": an app-level page in a modal (Settings, Themes, Usage),
 * centred, at most 1280 by 1280 and never closer than 48px to a window edge, so it
 * shrinks with the window. The sheet is a flex column that clips: its body lays out its
 * own scrolling regions.
 */
const dialogSizes = {
  default: "top-[14vh] w-full max-w-[calc(100%-2rem)]",
  sheet:
    "top-1/2 flex h-[min(1280px,calc(100vh-96px))] w-[min(1280px,calc(100vw-96px))] max-w-none -translate-y-1/2 flex-col overflow-hidden",
} as const

/** The frame's two widths: 448 for a question or a short form, 560 for a form with more in it. */
const frameWidths = {
  448: "max-w-[min(448px,calc(100%-2rem))]",
  560: "max-w-[min(560px,calc(100%-2rem))]",
} as const

type DialogContentProps = React.ComponentProps<typeof DialogPrimitive.Content> & {
  overlayClassName?: string
  size?: keyof typeof dialogSizes
  /**
   * Draws it in the frame that every dialog of the app has (DialogHeader, DialogBody, DialogNotice,
   * DialogButtons, DialogStep inside it): its padding, and its keys. ⌘Enter presses the main button
   * (DialogButton `main`); plain Enter presses nothing, also not from a field, so that a form is never
   * sent by a key meant for its text; a button that the user reached with Tab still takes Enter and
   * Space. No button has the keyboard when it opens: its first field has it, otherwise the dialog itself.
   */
  width?: keyof typeof frameWidths
  /** The × in its corner. Only for a dialog with no button row: one with buttons is closed by them, or Escape. */
  closeButton?: boolean
  /**
   * Asked by something that is not the user (a page, a plugin, a thread), which can time it to land under
   * a press meant for something else: its main and destructive buttons take no press, click or ⌘Enter, for
   * a moment after it shows and after each press (useArmed). They look the same meanwhile.
   */
  guarded?: boolean
  /** A new value starts the guard's wait over: what its buttons do has changed (the next request, a push). */
  guardKey?: unknown
}

/**
 * A closing dialog draws exactly what it drew last while open, until its exit animation is over.
 * What it showed is often state that closing clears (the request it asked, the thread it was
 * about), and drawn from that the dialog would change in its last frames: a question with no title
 * and a red Confirm. So while the dialog closes, everything it draws (children, classes, data and
 * aria attributes) comes from its last open render; only its event handlers stay current, as Radix
 * calls some of them (onCloseAutoFocus) once it is gone. It takes no presses then: what it asked
 * has its answer, and its buttons are those of a request that is over.
 */
function useDrawnWhileClosing(props: DialogContentProps): DialogContentProps {
  const open = React.useContext(DialogOpenContext)
  const [drawn, setDrawn] = React.useState(props)
  // Kept during render, as React's own pattern for a value from an earlier render (lib/dialogDrawn.ts
  // does the same for a value that a component inside reads itself).
  if (open !== false && drawn !== props) setDrawn(props)
  if (open !== false) return props
  const held: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(drawn)) if (!/^on[A-Z]/.test(key)) held[key] = value
  for (const [key, value] of Object.entries(props)) if (/^on[A-Z]/.test(key)) held[key] = value
  return held
}


/** Hands the content's element to the ref its user passed too, as Radix's composeRefs does. */
function passRef<T>(ref: React.Ref<T> | undefined, node: T | null): void {
  if (typeof ref === "function") ref(node)
  else if (ref) ref.current = node
}

function DialogContent(live: DialogContentProps) {
  const {
    className,
    overlayClassName,
    size = "default",
    width,
    closeButton = false,
    guarded = false,
    guardKey,
    children,
    onOpenAutoFocus,
    onCloseAutoFocus,
    onEscapeKeyDown,
    onKeyDown,
    ref,
    ...props
  } = useDrawnWhileClosing(live)
  const open = React.useContext(DialogOpenContext) !== false
  const armed = useArmed(guarded && open, guardKey)
  const [frame] = React.useState(newDialogFrame)
  const framed = width !== undefined
  const content = React.useRef<HTMLDivElement | null>(null)
  const kept = React.useRef<HTMLDivElement | null>(null)
  const setContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node
      passRef(ref, node)
    },
    [ref]
  )
  const way = React.useRef<WayBack | null>(null)
  const trigger = React.useRef<Element | null>(null)
  /** As it opens: where the keyboard goes back to, and the trigger that Radix gives it to instead. */
  const note = (el: Element) => {
    way.current = noteWayBack(el)
    trigger.current = triggerOf(el)
  }
  React.useLayoutEffect(() => {
    const el = content.current
    // Opened again before its exit was over (one question right after another): Radix kept the
    // content, so its autofocus does not run, and what had the keyboard went with the old question.
    if (open && el && el === kept.current && !el.contains(document.activeElement)) {
      note(el)
      if (framed) focusFirstField(el)
    }
    kept.current = el
  }, [open, framed])
  // Closed: the keyboard goes back to what had it when the dialog opened (shell/keyboardReturn.ts),
  // at once, so that keys typed while it fades out land there. The focus trap has let go by then:
  // React runs every effect's cleanup, the trap's too, before it runs an effect. A dialog with a
  // Dialog.Trigger leaves it to Radix, which hands it to the trigger; one with an onCloseAutoFocus
  // of its own decides once it has gone, and the keyboard goes back then unless it prevented that.
  const ownClose = onCloseAutoFocus !== undefined
  React.useEffect(() => {
    if (open || ownClose || way.current === null || trigger.current?.isConnected) return
    giveWayBack(way.current, content.current)
  }, [open, ownClose])
  React.useEffect(
    () => () => {
      if (way.current) leaveWayBack(way.current)
    },
    []
  )
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        data-width={width}
        data-guarded={guarded || undefined}
        className={cn(
          "fixed left-1/2 z-50 -translate-x-1/2 rounded-pane border bg-popover shadow-2xl outline-none data-[state=closed]:pointer-events-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0",
          dialogSizes[size],
          framed && cn("p-5 text-popover-foreground", frameWidths[width]),
          closeButton && "[&_[data-slot=dialog-header]]:pr-8",
          className
        )}
        onOpenAutoFocus={(e) => {
          // Before anything moves the keyboard in: what has it now is where it goes back.
          if (e.currentTarget instanceof Element) note(e.currentTarget)
          onOpenAutoFocus?.(e)
          if (!framed || e.defaultPrevented || !(e.currentTarget instanceof HTMLElement)) return
          e.preventDefault()
          focusFirstField(e.currentTarget)
        }}
        onCloseAutoFocus={(e) => {
          onCloseAutoFocus?.(e)
          if (e.defaultPrevented || way.current === null || trigger.current?.isConnected) return
          e.preventDefault()
          giveWayBack(way.current, e.currentTarget instanceof Element ? e.currentTarget : null)
        }}
        onEscapeKeyDown={(e) => {
          onEscapeKeyDown?.(e)
          if (e.defaultPrevented) return
          if (dialogStepBack(frame)) e.preventDefault()
        }}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (framed && frameTakes(e)) frameKeys(e)
        }}
        ref={setContent}
        {...props}
      >
        <FrameContext.Provider value={frame}>
          <ArmedContext.Provider value={armed}>{children}</ArmedContext.Provider>
        </FrameContext.Provider>
        {closeButton && (
          <DialogPrimitive.Close
            data-slot="dialog-x"
            aria-label="Close"
            className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "absolute top-3.5 right-3.5 text-muted-foreground")}
          >
            <XIcon aria-hidden />
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}


/** The buttons' row of a dialog that is not in the frame (no `width`); the frame's is DialogButtons. */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex justify-end gap-2", className)} {...props} />
}

// The frame's parts, which a page's dialog has too (pagelib/dialog.tsx).
export {
  DialogTrigger,
  DialogClose,
  DialogHeader,
  DialogSubtitle,
  DialogBody,
  DialogNotice,
  DialogButtons,
  DialogButton,
  DialogStep,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog-frame"

export { Dialog, DialogContent, DialogFooter }
