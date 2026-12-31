import * as React from "react"
import { XIcon } from "lucide-react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { buttonVariants } from "@/components/ui/button"
import { DialogOpenContext } from "@/lib/dialogDrawn"
import { useArmed } from "@/lib/useArmed"
import { cn } from "@/lib/utils"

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

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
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

/** The steps of a framed dialog that can go back (DialogStep `onBack`), for Escape. */
interface Frame {
  readonly backs: Set<{ shown: () => boolean; back: () => void }>
}

const FrameContext = React.createContext<Frame | null>(null)

/** Whether a guarded dialog's main and destructive buttons take a press yet (always, unguarded). */
const ArmedContext = React.createContext(true)

/** What takes the keyboard when a framed dialog or a step opens: a field to type in, or one marked `data-dialog-focus`. */
const FIELD =
  'input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=button]):not([type=submit]):not([type=reset]), textarea, select, [contenteditable="true"], [data-dialog-focus]'

/** Focuses the first field in `root` that shows, otherwise the dialog itself: never a button. */
function focusFirstField(root: HTMLElement): void {
  const field = [...root.querySelectorAll<HTMLElement>(FIELD)].find((el) => !el.closest("[inert]") && !(el as HTMLInputElement).disabled)
  ;(field ?? root.closest<HTMLElement>("[data-slot=dialog-content]") ?? root).focus({ preventScroll: true })
}

/** The frame's keys (DialogContent `width`): ⌘Enter presses the main button that shows, plain Enter nothing. */
function frameKeys(e: React.KeyboardEvent<HTMLElement>): void {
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
    onEscapeKeyDown,
    onKeyDown,
    ref,
    ...props
  } = useDrawnWhileClosing(live)
  const open = React.useContext(DialogOpenContext) !== false
  const armed = useArmed(guarded && open, guardKey)
  const [frame] = React.useState<Frame>(() => ({ backs: new Set() }))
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
  React.useLayoutEffect(() => {
    const el = content.current
    // Opened again before its exit was over (one question right after another): Radix kept the
    // content, so its autofocus does not run, and what had the keyboard went with the old question.
    if (framed && open && el && el === kept.current && !el.contains(document.activeElement)) focusFirstField(el)
    kept.current = el
  }, [open, framed])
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
          onOpenAutoFocus?.(e)
          if (!framed || e.defaultPrevented || !(e.currentTarget instanceof HTMLElement)) return
          e.preventDefault()
          focusFirstField(e.currentTarget)
        }}
        onEscapeKeyDown={(e) => {
          onEscapeKeyDown?.(e)
          if (e.defaultPrevented) return
          const step = [...frame.backs].find((s) => s.shown())
          if (!step) return
          e.preventDefault()
          step.back()
        }}
        onKeyDown={(e) => {
          onKeyDown?.(e)
          if (framed && !e.defaultPrevented) frameKeys(e)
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

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

/** The title and the muted lines under it (DialogTitle, then DialogSubtitle), stacked. */
function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-header" className={cn("flex flex-col gap-1", className)} {...props} />
}

/**
 * The muted lines under the title: what the dialog is about, a name that could be read as part of the
 * title (a thread's under "Snooze until"). Each child is a line: a pull request's `owner/repo #142`, then
 * its title. No dot between two things: a line each, or `project @ branch`.
 */
function DialogSubtitle({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-subtitle" className={cn("flex min-w-0 flex-col text-caption break-words", className)} {...props} />
}

/** What the dialog shows or asks for, under its header: fields, a list, its text (DialogDescription, muted). */
function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-body" className={cn("mt-4 grid min-w-0 gap-3.5 text-body-sm", className)} {...props} />
}

/**
 * A line above the buttons in the theme's warning or error colour, with no icon: what keeps the main
 * button from going ahead, what will be lost, why it was refused.
 */
function DialogNotice({ tone = "warning", className, ...props }: React.ComponentProps<"p"> & { tone?: "warning" | "error" }) {
  return (
    <p
      data-slot="dialog-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
      className={cn("mt-4 text-caption break-words", tone === "error" ? "text-cf-error-text" : "text-cf-warning-text", className)}
      {...props}
    />
  )
}

/**
 * The buttons' row, at the end: the main button at the right, the others to its left, and `start`, a
 * group at the left (Show diff, Open pull request, a step's way to delete). Only DialogButtons in it.
 */
function DialogButtons({ start, className, children, ...props }: React.ComponentProps<"div"> & { start?: React.ReactNode }) {
  return (
    <div data-slot="dialog-buttons" className={cn("mt-5 flex items-center gap-2", className)} {...props}>
      {Boolean(start) && (
        // Its first button's text lines up with the dialog's text, as the sketch has it.
        <div data-slot="dialog-buttons-start" className="-ml-3 mr-auto flex min-w-0 items-center gap-1">
          {start}
        </div>
      )}
      <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>
    </div>
  )
}

type DialogButtonProps = Omit<React.ComponentProps<"button">, "children" | "autoFocus" | "type"> & {
  /** Words alone: a dialog's buttons have no icons. It says what happens ("Remove worktree", not "OK"). */
  children: string
  /** The one filled button, at the right, in the theme's primary colour; ⌘Enter presses it. */
  main?: boolean
  /** It destroys: as the main button filled in the theme's destructive colour, otherwise its text in the error colour. */
  destructive?: boolean
}

/**
 * A button of a dialog's row: a text button, or the main one. None takes the keyboard when the dialog
 * opens (no autoFocus). In a guarded dialog the main and destructive ones take no press until it is
 * armed, and look as they will then: nothing dims.
 */
function DialogButton({ main = false, destructive = false, className, onClick, ...props }: DialogButtonProps) {
  const armed = React.useContext(ArmedContext)
  const answer = main || destructive
  const waits = answer && !armed
  return (
    <button
      type="button"
      data-slot="dialog-button"
      data-dialog-main={main || undefined}
      data-destructive={destructive || undefined}
      data-confirm-answer={answer || undefined}
      aria-disabled={waits || undefined}
      className={cn(
        buttonVariants({ variant: main ? "default" : "ghost", size: "sm" }),
        main && destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        !main && destructive && "text-cf-error-text hover:text-cf-error-text",
        className
      )}
      onClick={(e) => {
        if (waits) {
          e.preventDefault()
          return
        }
        onClick?.(e)
      }}
      {...props}
    />
  )
}

type DialogStepProps = React.ComponentProps<"div"> & {
  /** Whether this step is the one on screen. The others stay as they were: their fields, scroll and cursor. */
  shown: boolean
  /** The way back to the step before it: its Back button calls this, and Escape does while it shows. */
  onBack?: () => void
}

/**
 * One step of a dialog that asks a second question in itself (delete in the edit dialog, the follow-up
 * of Add project): the steps sit side by side in DialogContent and one shows. A step that is not shown
 * stays mounted, out of sight and out of reach, so going back finds its text, scroll and cursor where
 * they were; the step that shows gets the keyboard on its first field, or the dialog, never a button.
 */
function DialogStep({ shown, onBack, className, children, onFocus, ...props }: DialogStepProps) {
  const frame = React.useContext(FrameContext)
  const ref = React.useRef<HTMLDivElement>(null)
  const back = React.useRef(onBack)
  /** What had the keyboard in this step last, and its selection when the step went. */
  const focused = React.useRef<HTMLElement | null>(null)
  const selection = React.useRef<[number | null, number | null, "forward" | "backward" | "none" | null] | null>(null)
  /** The dialog's own scroll while this step showed. */
  const scroll = React.useRef(0)
  const was = React.useRef(shown)

  React.useLayoutEffect(() => {
    back.current = onBack
  })

  React.useEffect(() => {
    if (!frame) return
    const entry = { shown: () => ref.current?.dataset.shown === "true" && back.current !== undefined, back: () => back.current?.() }
    frame.backs.add(entry)
    return () => {
      frame.backs.delete(entry)
    }
  }, [frame])

  // The dialog scrolls as one: its scroll is this step's while it shows. Read as it scrolls, since by
  // the time the step goes the layout has already changed under it.
  React.useEffect(() => {
    const content = ref.current?.closest<HTMLElement>("[data-slot=dialog-content]")
    if (!shown || !content) return
    const read = () => {
      scroll.current = content.scrollTop
    }
    content.addEventListener("scroll", read, { passive: true })
    return () => {
      content.removeEventListener("scroll", read)
    }
  }, [shown])

  React.useLayoutEffect(() => {
    if (was.current === shown) return
    was.current = shown
    const el = ref.current
    if (!el) return
    const f = focused.current
    if (!shown) {
      // A text field keeps its selection after it lost the keyboard; read it now all the same.
      selection.current = f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement ? [f.selectionStart, f.selectionEnd, f.selectionDirection] : null
      return
    }
    const content = el.closest<HTMLElement>("[data-slot=dialog-content]")
    if (content) content.scrollTop = scroll.current
    if (!f?.isConnected || !el.contains(f)) {
      focusFirstField(el)
      return
    }
    f.focus({ preventScroll: true })
    const kept = selection.current
    if (kept && (f instanceof HTMLInputElement || f instanceof HTMLTextAreaElement)) {
      try {
        f.setSelectionRange(kept[0], kept[1], kept[2] ?? undefined)
      } catch {
        // An input type without a selection (number, email) keeps what focus gave it.
      }
    }
  }, [shown])

  return (
    <div
      ref={ref}
      data-slot="dialog-step"
      data-shown={shown}
      inert={!shown}
      aria-hidden={shown ? undefined : true}
      className={cn(!shown && "invisible h-0 overflow-hidden", className)}
      onFocus={(e) => {
        focused.current = e.target
        onFocus?.(e)
      }}
      {...props}
    >
      {children}
    </div>
  )
}

/** The buttons' row of a dialog that is not in the frame (no `width`); the frame's is DialogButtons. */
function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="dialog-footer" className={cn("flex justify-end gap-2", className)} {...props} />
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return <DialogPrimitive.Title data-slot="dialog-title" className={cn("text-heading", className)} {...props} />
}

/** Muted text: under the title of a dialog that is not in the frame, a question's text in its body (DialogBody). */
function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-caption", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogTrigger,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogSubtitle,
  DialogBody,
  DialogNotice,
  DialogButtons,
  DialogButton,
  DialogStep,
  DialogFooter,
  DialogTitle,
  DialogDescription,
}
