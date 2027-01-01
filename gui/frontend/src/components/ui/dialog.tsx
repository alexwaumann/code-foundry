import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { DialogX } from "@/lib/DialogX"
import { DialogOpenContext } from "@/lib/dialogDrawn"
import {
  ArmedContext,
  dialogDismiss,
  DialogRootContext,
  focusFirstField,
  FrameContext,
  frameKeys,
  frameTakes,
  layerOpen,
  shownTitleId,
  newDialogFrame,
  OpenedDialogContext,
  useDialogRoot,
  type DialogOptions,
} from "@/lib/dialogFrame"
import {
  DIALOG_ANIMATION,
  DIALOG_BACKDROP,
  DIALOG_BOUNDS,
  DIALOG_BOX,
  DIALOG_FRAME,
  DIALOG_POSITIONS,
  DIALOG_SHEET,
  DIALOG_UNFRAMED_WIDTH,
  dialogBox,
  dialogWidthPx,
  type DialogHeight,
  type DialogWidth,
} from "@/lib/dialogPolicy"
import type { DialogCancelReason } from "@/lib/dialogResult"
import { useArmed } from "@/lib/useArmed"
import { cn } from "@/lib/utils"
import { giveWayBack, leaveWayBack, noteWayBack, triggerOf, type WayBack } from "@/shell/keyboardReturn"

type DialogProps = Omit<React.ComponentProps<typeof DialogPrimitive.Root>, "onOpenChange"> &
  DialogOptions & {
    /** Opened by its DialogTrigger, or closed through its one close path, saying why. */
    onOpenChange?: (open: boolean, reason?: DialogCancelReason) => void
  }

/**
 * One of the app's dialogs: `open` and `onOpenChange`, or uncontrolled. Every close goes one way
 * (lib/dialogFrame.ts newDialogCloser): a request with its reason, a step's way back for Escape, the
 * option for that reason, onBeforeClose, and then onOpenChange(false, reason).
 */
function Dialog({ open, defaultOpen, onOpenChange, position, dismissOnOutsideClick, dismissOnEscape, closeButton, onBeforeClose, ...props }: DialogProps) {
  // Uncontrolled, it keeps its own open state, so that its content knows it too.
  const [own, setOwn] = React.useState(defaultOpen ?? false)
  const shown = open ?? own
  const root = useDialogRoot(shown, { position, dismissOnOutsideClick, dismissOnEscape, closeButton, onBeforeClose }, (reason) => {
    setOwn(false)
    onOpenChange?.(false, reason)
  })
  return (
    <DialogOpenContext.Provider value={shown}>
      <DialogRootContext.Provider value={root}>
        <DialogPrimitive.Root
          data-slot="dialog"
          {...props}
          open={shown}
          onOpenChange={(next) => {
            if (!next) {
              root.request("close")
              return
            }
            setOwn(true)
            onOpenChange?.(true)
          }}
        />
      </DialogRootContext.Provider>
    </DialogOpenContext.Provider>
  )
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

/** Every modal's backdrop (lib/dialogPolicy.ts). A dialog may pass a darker scrim (overlayClassName, the attachment lightbox). */
function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return <DialogPrimitive.Overlay data-slot="dialog-overlay" className={cn(DIALOG_BACKDROP, DIALOG_ANIMATION.backdrop, className)} {...props} />
}

type DialogContentProps = React.ComponentProps<typeof DialogPrimitive.Content> & {
  overlayClassName?: string
  /**
   * "sheet": an app-level page in a modal (Settings, Themes, Usage), centred, at most 1280 by 1280 and
   * never closer than 48px to a window edge, so it shrinks with the window; a flex column that clips,
   * whose body lays out its own scrolling regions. It is not framed.
   */
  size?: "default" | "sheet"
  /**
   * In the frame that every dialog of the app has (the default; DialogHeader, DialogBody, DialogNotice,
   * DialogButtons, DialogStep inside it): its padding, its bounds and its keys. ⌘Enter presses the main
   * button (DialogButton `main`); plain Enter presses nothing, also not from a field, so that a form is
   * never sent by a key meant for its text; a button that the user reached with Tab still takes Enter
   * and Space. No button has the keyboard when it opens: its first field has it, otherwise the dialog
   * itself. `false` for one that lays itself out (design/dialogs.test.ts lists them, with why).
   */
  frame?: boolean
  /** "sm" 448 (the default), "md" 560, "lg" 720, or its own in CSS pixels: never wider than the window. */
  width?: DialogWidth
  /** As tall as its content (the default), or its own in CSS pixels: never taller than the window, past which it scrolls. */
  height?: DialogHeight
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
    frame: framedProp,
    width,
    height,
    guarded = false,
    guardKey,
    children,
    style,
    onOpenAutoFocus,
    onCloseAutoFocus,
    onEscapeKeyDown,
    onInteractOutside,
    onFocusOutside,
    onKeyDown,
    ref,
    ...props
  } = useDrawnWhileClosing(live)
  const open = React.useContext(DialogOpenContext) !== false
  const root = React.useContext(DialogRootContext)
  // Where it sits and its ×, as it drew them last while open: a caller may change them as it closes.
  const now = { position: root?.settings.position ?? "upper", closeButton: root?.settings.closeButton ?? false }
  const [drawnAs, setDrawnAs] = React.useState(now)
  if (open && (drawnAs.position !== now.position || drawnAs.closeButton !== now.closeButton)) setDrawnAs(now)
  const { position, closeButton } = open ? now : drawnAs
  const armed = useArmed(guarded && open, guardKey)
  const [frame] = React.useState(newDialogFrame)
  const framed = framedProp ?? size !== "sheet"
  const content = React.useRef<HTMLDivElement | null>(null)
  const [namedBy, setNamedBy] = React.useState<string | undefined>(undefined)
  const kept = React.useRef<HTMLDivElement | null>(null)
  const opened = React.useContext(OpenedDialogContext)
  const setContent = React.useCallback(
    (node: HTMLDivElement | null) => {
      content.current = node
      // Its portal draws it a render after DialogContent's, so it is named here as well.
      if (node) setNamedBy(shownTitleId(node))
      passRef(ref, node)
      // Opened by a call (lib/openDialog.ts): it shows, or it has gone.
      opened?.element(node)
    },
    [ref, opened]
  )
  // Whether a layer of it (a popover) was open as a press began: Radix tells of the press at its
  // click, by when the popover it closed has gone, and the press was only that popover's.
  const layerAtPress = React.useRef(false)
  React.useEffect(() => {
    if (!open) return
    const press = () => {
      layerAtPress.current = content.current !== null && layerOpen(content.current)
    }
    document.addEventListener("pointerdown", press, true)
    return () => {
      document.removeEventListener("pointerdown", press, true)
    }
  }, [open])
  // Made as a handler calls it: it reads the content, which is not there while rendering.
  const dismiss = () => dialogDismiss((reason, at) => root?.request(reason, at), () => ({ frame, content: content.current }), () => layerAtPress.current)
  /** Focus going out: Radix calls onInteractOutside for it too, and it closes nothing (modal keeps it in). */
  const [focusOut] = React.useState(() => new WeakSet<Event>())
  // Named by the title of the step that shows, not Radix's one id for every title.
  React.useLayoutEffect(() => {
    if (content.current) setNamedBy(shownTitleId(content.current))
  }, [children, open])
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
  const sized = framed || width !== undefined || height !== undefined
  return (
    <DialogPortal>
      <DialogOverlay className={overlayClassName} />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        data-size={size}
        data-framed={framed || undefined}
        data-position={size === "sheet" ? "center" : position}
        // The width it is bounded to, in pixels, for a test or a check to read.
        data-width={sized ? dialogWidthPx(width) : undefined}
        data-guarded={guarded || undefined}
        aria-labelledby={namedBy}
        className={cn(
          DIALOG_BOX,
          DIALOG_ANIMATION.box,
          size === "sheet" ? cn(DIALOG_POSITIONS.center, DIALOG_SHEET) : DIALOG_POSITIONS[position],
          framed ? cn(DIALOG_FRAME, size !== "sheet" && DIALOG_BOUNDS[position]) : size !== "sheet" && DIALOG_UNFRAMED_WIDTH,
          closeButton && "[&_[data-slot=dialog-header]]:pr-8",
          className
        )}
        style={sized ? { ...dialogBox(width, height), ...style } : style}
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
          // The one close path decides: a step's way back, then the option, then onBeforeClose.
          if (!e.defaultPrevented) dismiss().escape(e)
        }}
        onFocusOutside={(e) => {
          focusOut.add(e)
          onFocusOutside?.(e)
        }}
        onInteractOutside={(e) => {
          // The caller's first: it may keep a press on a toast's button from closing it.
          onInteractOutside?.(e)
          if (e.defaultPrevented) return
          if (focusOut.has(e)) e.preventDefault()
          else dismiss().outside(e)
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
        {closeButton && <DialogX />}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}


/** The buttons' row of a dialog that is not in the frame (`frame={false}`); the frame's is DialogButtons. */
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
