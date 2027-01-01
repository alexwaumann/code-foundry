/**
 * The parts of the dialog frame that every dialog of the app has, and a plugin page's too: what goes
 * inside DialogContent (components/ui/dialog.tsx for the app's, pagelib/dialog.tsx for a page's).
 */
import * as React from "react"
import { Dialog as DialogPrimitive } from "radix-ui"
import { buttonVariants } from "@/components/ui/button"
import { ArmedContext, DialogRootContext, FrameContext, focusFirstField } from "@/lib/dialogFrame"
import { cn } from "@/lib/utils"

/** Inside a DialogButtons row: a DialogClose there is its Cancel. */
const RowContext = React.createContext(false)

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}


/**
 * Closes it, through the dialog's one close path (lib/dialogFrame.ts): in the button row its Cancel
 * (reason `cancel`), anywhere else `close`.
 */
function DialogClose({ onClick, ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  const root = React.useContext(DialogRootContext)
  const inRow = React.useContext(RowContext)
  return (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      onClick={(e) => {
        onClick?.(e)
        if (e.defaultPrevented || !root) return
        e.preventDefault()
        root.request(inRow ? "cancel" : "close")
      }}
      {...props}
    />
  )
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

/** A notice's tone: its text in the theme's colour of that name. */
type DialogNoticeTone = "info" | "success" | "warning" | "error"

const noticeText = {
  info: "text-cf-info-text",
  success: "text-cf-success-text",
  warning: "text-cf-warning-text",
  error: "text-cf-error-text",
} as const satisfies Record<DialogNoticeTone, string>

/**
 * A line above the buttons in the theme's colour for its tone, with no icon and no box: what keeps the
 * main button from going ahead, what will be lost, why it was refused, what went well. An error is
 * announced at once, the others politely.
 */
function DialogNotice({ tone = "warning", className, ...props }: React.ComponentProps<"p"> & { tone?: DialogNoticeTone }) {
  return (
    <p
      data-slot="dialog-notice"
      data-tone={tone}
      role={tone === "error" ? "alert" : "status"}
      className={cn("mt-4 text-caption break-words", noticeText[tone], className)}
      {...props}
    />
  )
}

/**
 * The buttons' row, at the end: the main button at the right, the others to its left, and at the left
 * `start`, a group of buttons (Show diff, Open pull request, a step's way to delete), or `note`, a
 * muted line of text (when a snooze ends, "Saved as you change it"). Only DialogButtons in it, and
 * text alone in the note (design/dialogs.test.ts). In a narrow window a long label is cut rather
 * than push a button out of the dialog.
 */
function DialogButtons({ start, note, className, children, ...props }: React.ComponentProps<"div"> & { start?: React.ReactNode; note?: React.ReactNode }) {
  return (
    <RowContext.Provider value>
      <div data-slot="dialog-buttons" className={cn("mt-5 flex items-center gap-2", className)} {...props}>
        {Boolean(start) && (
          // Its first button's text lines up with the dialog's text, as the sketch has it.
          <div data-slot="dialog-buttons-start" className="-ml-3 mr-auto flex min-w-0 items-center gap-1">
            {start}
          </div>
        )}
        {Boolean(note) && (
          // Its digits keep their width as it changes (a time picked in the snooze dialog).
          <p data-slot="dialog-buttons-note" className="mr-auto min-w-0 truncate text-caption text-cf-text-muted tabular-nums">
            {note}
          </p>
        )}
        <div className="ml-auto flex min-w-0 items-center gap-2">{children}</div>
      </div>
    </RowContext.Provider>
  )
}

type DialogButtonProps = Omit<React.ComponentProps<"button">, "children" | "autoFocus" | "type"> & {
  /** Words alone: a dialog's buttons have no icons. It says what happens ("Remove worktree", not "OK"). */
  children: string
  /** The one filled button, at the right, in the theme's primary colour; ⌘Enter presses it. */
  main?: boolean
  /** It destroys: as the main button filled in the theme's destructive colour, otherwise its text in the error colour. */
  destructive?: boolean
  /**
   * What it started is running: it takes no press (click, ⌘Enter, Enter on it), says so to assistive
   * technology, keeps the keyboard if it had it, and neither dims nor narrows.
   */
  pending?: boolean
  /** Its words while pending ("Merging…"); left out, it keeps its own. */
  pendingLabel?: string
}

/**
 * A button of a dialog's row: a text button, or the main one. None takes the keyboard when the dialog
 * opens (no autoFocus). In a guarded dialog the main and destructive ones take no press until it is
 * armed, and look as they will then: nothing dims.
 */
function DialogButton({ main = false, destructive = false, pending = false, pendingLabel, className, onClick, children, style, ...props }: DialogButtonProps) {
  const armed = React.useContext(ArmedContext)
  const answer = main || destructive
  const waits = answer && !armed
  const ref = React.useRef<HTMLButtonElement>(null)
  /** Its width while not pending: it keeps that while a shorter pending label shows. */
  const wide = React.useRef(0)
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (!pending) {
      el.style.minWidth = ""
      wide.current = el.getBoundingClientRect().width
    } else if (wide.current > 0) {
      el.style.minWidth = `${String(wide.current)}px`
    }
  })
  return (
    <button
      ref={ref}
      type="button"
      data-slot="dialog-button"
      data-dialog-main={main || undefined}
      data-destructive={destructive || undefined}
      data-confirm-answer={answer || undefined}
      aria-disabled={waits || undefined}
      aria-busy={pending || undefined}
      className={cn(
        buttonVariants({ variant: main ? "default" : "ghost", size: "sm" }),
        // In a narrow window the main button's long label is cut, and the others keep theirs: "Cancel" stays whole.
        main ? "min-w-0 shrink" : "shrink-0",
        // What the base button fades, without its sizes: the width a pending button keeps (below) applies
        // at once, where transition-all grew it back from the pending label's over a moment.
        "transition-[color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,box-shadow,opacity]",
        main && destructive && "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        !main && destructive && "text-cf-error-text hover:text-cf-error-text",
        className
      )}
      style={style}
      onClick={(e) => {
        if (waits || pending) {
          e.preventDefault()
          return
        }
        onClick?.(e)
      }}
      {...props}
    >
      <span className="truncate">{pending && pendingLabel ? pendingLabel : children}</span>
    </button>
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


/** The dialog's name. Each has an id of its own: the dialog is named by the one of the step that shows (useShownTitle). */
function DialogTitle({ className, id, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  const own = React.useId()
  return <DialogPrimitive.Title data-slot="dialog-title" id={id ?? own} className={cn("text-heading", className)} {...props} />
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


export type { DialogNoticeTone }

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
}
