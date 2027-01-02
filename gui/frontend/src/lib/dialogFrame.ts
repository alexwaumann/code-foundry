/**
 * What the dialog frame's parts (components/ui/dialog-frame.tsx) share with the dialog that holds them:
 * the app's DialogContent (components/ui/dialog.tsx), or a plugin page's, drawn in a window of its own
 * over the app (pagelib/dialog.tsx). Both provide FrameContext and ArmedContext around them, and keep
 * the same keys with frameKeys, focusFirstField and dialogStepBack. Apart from both, so that the page
 * library's declarations reach the parts without the app's Dialog, which has the page's name
 * (scripts/pluginTypes.ts).
 */
import * as React from "react"
import { DIALOG_DEFAULTS, type DialogPosition } from "@/lib/dialogPolicy"
import { userReason, type DialogCancelReason, type DialogError } from "@/lib/dialogResult"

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

/** The frame's keys: ⌘Enter presses the main button that shows, plain Enter nothing. */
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

/** What a `Dialog` says about itself, for every host (lib/dialogPolicy.ts has the defaults). */
export interface DialogOptions {
  /** Its top 14% down the window ("upper"), or in the middle ("center"). */
  position?: DialogPosition
  /** A press outside it closes it. */
  dismissOnOutsideClick?: boolean
  /** Escape closes it. Off, it needs a way out that shows: an enabled button in it. */
  dismissOnEscape?: boolean
  /** The × in its corner. Only for a dialog with no button row: one with buttons is closed by them, or Escape. */
  closeButton?: boolean
  /**
   * Asked before it closes for a reason of the user's: true closes it, false or a throw keeps it open. It may take its
   * time; meanwhile another request to close does nothing. Not asked when its owner went or who opened
   * it took it back.
   */
  onBeforeClose?: (reason: DialogCancelReason) => boolean | Promise<boolean>
}

/** The options with their defaults filled in. */
export type DialogSettings = Required<Omit<DialogOptions, "onBeforeClose">>

export function dialogSettings(options: DialogOptions): DialogSettings {
  return {
    position: options.position ?? DIALOG_DEFAULTS.position,
    dismissOnOutsideClick: options.dismissOnOutsideClick ?? DIALOG_DEFAULTS.dismissOnOutsideClick,
    dismissOnEscape: options.dismissOnEscape ?? DIALOG_DEFAULTS.dismissOnEscape,
    closeButton: options.closeButton ?? DIALOG_DEFAULTS.closeButton,
  }
}

/** Where a request to close comes from inside: the frame whose step may go back, and the element that shows. */
export interface CloseAt {
  frame?: Frame
  content?: HTMLElement | null
}

/** A check before a close, for a reason of the user's: false, or a throw, keeps the dialog open. */
export type BeforeClose = (reason: DialogCancelReason) => boolean | Promise<boolean>

/** What a dialog's root (the app's Dialog, a page's) gives its content and its parts. */
export interface DialogRoot {
  open: boolean
  settings: DialogSettings
  /** The one way to close it (newDialogCloser). */
  request: (reason: DialogCancelReason, at?: CloseAt) => void
  /** Adds a check of its content's own before the Dialog's onBeforeClose (useBeforeClose); returns the way to take it out. */
  check: (check: BeforeClose) => () => void
}
export const DialogRootContext = React.createContext<DialogRoot | null>(null)

/**
 * What the one who opened a dialog by a call (lib/openDialog.ts) hears from its host: the element it
 * is drawn in once it shows, and null once that has gone; and why it could not show (a page's: the
 * app refused it, or no window opened). A Dialog that no call opened has none.
 */
export interface OpenedDialog {
  element: (el: HTMLElement | null) => void
  failed: (error: DialogError) => void
}
export const OpenedDialogContext = React.createContext<OpenedDialog | null>(null)

/** What the closer reads at the moment of a request: the root's current options and how it closes. */
export interface CloserLive {
  settings: DialogSettings
  onBeforeClose?: DialogOptions["onBeforeClose"]
  /** Closes it: `onOpenChange(false, reason)`, or a result settled. */
  commit: (reason: DialogCancelReason) => void
}

export interface DialogCloser {
  /** A request to close, read against the root's options and close as they are when it asks (live). */
  request: (live: () => CloserLive, reason: DialogCancelReason, at?: CloseAt) => void
  /** It opened (again): what a request asked before is over. */
  opened: () => void
  /** Its root went: an answer still to come closes nothing. */
  ended: () => void
}

function isThenable(value: unknown): value is PromiseLike<boolean> {
  return typeof value === "object" && value !== null && typeof (value as { then?: unknown }).then === "function"
}

/** An enabled button that shows in it: a way out that the user can reach without Escape. */
function wayOut(content: HTMLElement | null | undefined): boolean {
  if (!content) return false
  return Array.from(content.querySelectorAll<HTMLButtonElement>("button")).some(
    (b) => !b.disabled && b.getAttribute("aria-disabled") !== "true" && !b.closest("[inert], [hidden], [aria-hidden=true]"),
  )
}

/**
 * The one path every close takes, for every host: a request with its reason, then a step that shows
 * with a way back takes Escape, then the option for that reason, then onBeforeClose, and only then the
 * root closes. What is not the user's (owner-gone, aborted) closes at once.
 */
export function newDialogCloser(): DialogCloser {
  let busy = false
  /** Counts the openings and closes: an answer from onBeforeClose that came late closes nothing. */
  let turn = 0
  const commit = (live: () => CloserLive, reason: DialogCancelReason) => {
    turn++
    busy = false
    live().commit(reason)
  }
  return {
    opened: () => {
      turn++
      busy = false
    },
    ended: () => {
      turn++
      busy = false
    },
    request: (live, reason, at) => {
      if (!userReason(reason)) {
        commit(live, reason)
        return
      }
      if (reason === "escape" && at?.frame && dialogStepBack(at.frame)) return
      const { settings, onBeforeClose } = live()
      if (reason === "outside" && !settings.dismissOnOutsideClick) return
      if (reason === "escape" && !settings.dismissOnEscape) {
        if (wayOut(at?.content)) return
        console.warn("Dialog: dismissOnEscape is off, but no enabled button shows in it, so Escape closes it.")
      }
      if (busy) return
      if (!onBeforeClose) {
        commit(live, reason)
        return
      }
      const asked = turn
      let answer: ReturnType<NonNullable<DialogOptions["onBeforeClose"]>>
      try {
        answer = onBeforeClose(reason)
      } catch (err) {
        console.error("Dialog: onBeforeClose threw, so it stays open.", err)
        return
      }
      // Only false keeps it open: a page's JavaScript that returns nothing closes it.
      const keeps = (ok: unknown) => ok === false
      if (!isThenable(answer)) {
        if (!keeps(answer)) commit(live, reason)
        return
      }
      busy = true
      void answer.then(
        (ok) => {
          if (turn !== asked) return
          busy = false
          if (!keeps(ok)) commit(live, reason)
        },
        (err: unknown) => {
          if (turn !== asked) return
          busy = false
          console.error("Dialog: onBeforeClose threw, so it stays open.", err)
        },
      )
    },
  }
}

/**
 * The checks in order, each after the one before let go: false from any keeps it open. A check that
 * takes its time holds the ones after it until it answers.
 */
function checkInTurn(checks: readonly BeforeClose[], reason: DialogCancelReason): boolean | Promise<boolean> {
  // Only false keeps it open: a page's JavaScript that returns nothing lets go.
  const keeps = (ok: unknown) => ok === false
  for (const [i, check] of checks.entries()) {
    const answer = check(reason)
    if (isThenable(answer)) return Promise.resolve(answer).then((ok) => (keeps(ok) ? false : checkInTurn(checks.slice(i + 1), reason)))
    if (keeps(answer)) return false
  }
  return true
}

/**
 * A root's closer, kept across renders with its current options, and told when it opens: what both
 * hosts' `Dialog` run. Its content's own checks (useBeforeClose) come before the Dialog's onBeforeClose.
 */
export function useDialogRoot(open: boolean, options: DialogOptions, commit: (reason: DialogCancelReason) => void): DialogRoot {
  const settings = dialogSettings(options)
  const [checks] = React.useState(() => new Set<BeforeClose>())
  // Kept for the root's life, so that a check stays in its place as the options change.
  const [check] = React.useState(() => (c: BeforeClose) => {
    checks.add(c)
    return () => {
      checks.delete(c)
    }
  })
  const given = options.onBeforeClose
  // What the closer reads at a request: this render's options and close, and the checks as they are then.
  const live = React.useRef<CloserLive>({ settings, onBeforeClose: given, commit })
  React.useLayoutEffect(() => {
    live.current = {
      settings,
      onBeforeClose: (reason) => checkInTurn(given ? [...checks, given] : [...checks], reason),
      commit,
    }
  })
  const [closer] = React.useState(newDialogCloser)
  React.useLayoutEffect(() => {
    if (open) closer.opened()
  }, [open, closer])
  React.useEffect(() => closer.ended, [closer])
  const { position, dismissOnOutsideClick, dismissOnEscape, closeButton } = settings
  return React.useMemo(
    () => ({
      open,
      settings: { position, dismissOnOutsideClick, dismissOnEscape, closeButton },
      request: (reason: DialogCancelReason, at?: CloseAt) => {
        closer.request(() => live.current, reason, at)
      },
      check,
    }),
    [open, position, dismissOnOutsideClick, dismissOnEscape, closeButton, closer, check],
  )
}

/**
 * The dialog's own check before a close, from inside it: work of its own that still runs, which the
 * one who opened it does not see (a thread that starts). It comes before the Dialog's onBeforeClose,
 * which is asked only once it lets go, by the same rules: asked for the user's reasons only (not when
 * its owner went, when it was taken back, or when it resolves), and false or a throw keeps it open.
 * It reads the state of the render that is on screen, and goes with its component. It works in any
 * Dialog, the declarative one too, as it is the root's; outside one it throws.
 */
export function useBeforeClose(check: BeforeClose): void {
  const root = React.useContext(DialogRootContext)
  if (!root) throw new Error("useBeforeClose: called outside a dialog. It belongs in what a Dialog or a defineDialog draws.")
  const latest = React.useRef(check)
  React.useLayoutEffect(() => {
    latest.current = check
  })
  const add = root.check
  React.useLayoutEffect(() => add((reason) => latest.current(reason)), [add])
}

/**
 * Whether the dialog it is drawn in still shows, read at any time (after an await): false from the
 * moment the dialog has its result (closed by the user, resolved, or taken back), not only once its
 * exit has been drawn, and false once it has gone. A run that outlives its dialog asks it before it
 * shows what it got there (stores/askedOpenDialog.ts runAsked). Outside a dialog it throws.
 */
export function useDialogShown(): () => boolean {
  const root = React.useContext(DialogRootContext)
  if (!root) throw new Error("useDialogShown: called outside a dialog. It belongs in what a Dialog or a defineDialog draws.")
  const open = root.open
  const shown = React.useRef(open)
  React.useLayoutEffect(() => {
    shown.current = open
    return () => {
      shown.current = false
    }
  }, [open])
  const [read] = React.useState(() => () => shown.current)
  return read
}

/**
 * What sits over a dialog and takes a press outside it first: an open select, menu, popover or hover
 * card, by their contents' slots and Radix's wrapper around what it positions. Tooltips do not count
 * (one can still show as the pointer leaves for the backdrop), nor anything inside the dialog, nor a
 * list that is only a role (a page's listbox of rows behind the dialog is no layer).
 */
const LAYERS =
  "[data-radix-popper-content-wrapper], [data-slot=popover-content], [data-slot=select-content], [data-slot=dropdown-menu-content], [data-slot=context-menu-content], [data-slot=hover-card-content]"

/** Whether a layer of the dialog is open over it (LAYERS), in the dialog's own document. */
export function layerOpen(content: Element): boolean {
  return Array.from(content.ownerDocument.querySelectorAll(LAYERS)).some((el) => !content.contains(el) && !el.querySelector("[data-slot=tooltip-content]"))
}

/** The events a host's dismissable layer hands over: only what the close path reads of them. */
export interface EscapeEvent {
  preventDefault(): void
  isComposing?: boolean
  keyCode?: number
}
export interface OutsideEvent {
  preventDefault(): void
}

/**
 * The two ways the user dismisses a dialog without a button, as both hosts hand them over: the app's
 * from Radix's Content (onEscapeKeyDown, a press outside), the page's from its own listeners. Each
 * takes the event's default, so that nothing but the close path closes it, and asks it with the
 * reason, which Radix's own onOpenChange(false) does not say.
 */
export interface DialogDismiss {
  escape: (e: EscapeEvent) => void
  outside: (e: OutsideEvent) => void
}

/**
 * `layerAtPress` says whether a layer was open as the press began, for a host that hears of the press
 * only at its click (Radix), by when the popover it closed has gone. Without it, the layers are
 * looked at now.
 */
export function dialogDismiss(request: DialogRoot["request"], at: () => CloseAt, layerAtPress?: () => boolean): DialogDismiss {
  return {
    escape: (e) => {
      e.preventDefault()
      // Escape while an input method composes ends the composing, and only that (229: WebKit's keyCode then).
      if (e.isComposing || e.keyCode === 229) return
      request("escape", at())
    },
    outside: (e) => {
      e.preventDefault()
      const { content } = at()
      // A press outside an open popover closes that, and leaves the dialog.
      if (layerAtPress ? layerAtPress() : !!content && layerOpen(content)) return
      request("outside", at())
    },
  }
}

/**
 * What Radix's dialog Content tells of the user's ways out: Escape, a press outside, focus going out.
 * Its own event types, written out: Radix is imported only by components/ui.
 */
export interface ContentDismiss {
  onEscapeKeyDown: (e: KeyboardEvent) => void
  onFocusOutside: (e: CustomEvent<{ originalEvent: FocusEvent }>) => void
  onInteractOutside: (e: CustomEvent<{ originalEvent: PointerEvent }> | CustomEvent<{ originalEvent: FocusEvent }>) => void
}

/** The Escape of each app dialog that is open, by its content (useContentDismiss). */
const escapes = new WeakMap<Element, (e: KeyboardEvent) => void>()

/**
 * The Escape of the dialog the keyboard is in, when that is another dialog opened over `mine` (after it
 * in the document, as portals go); else null, and `mine` takes the Escape. Radix says which layer is on
 * top as each one renders, and a dialog that has just opened is drawn and has the keyboard a few
 * frames before the layers render again: on a busy Mac an Escape then went to the dialog under it (the
 * Settings sheet closed under its Logs).
 */
function escapeAbove(mine: Element | null, target: EventTarget | null): ((e: KeyboardEvent) => void) | null {
  const theirs = target instanceof Element ? target.closest("[data-slot=dialog-content]") : null
  if (!mine || !theirs || theirs === mine || mine.contains(theirs) || theirs.contains(mine)) return null
  if (!(mine.compareDocumentPosition(theirs) & Node.DOCUMENT_POSITION_FOLLOWING)) return null
  return escapes.get(theirs) ?? null
}

/**
 * The handlers of Radix's dialog Content for both hosts: Escape and a press outside go to the close
 * path with their reason (dialogDismiss), focus going out closes nothing, and Radix's own dismiss never
 * runs. A caller's own handlers (`own`) come first and may prevent it. `doc` is the document the content
 * is in while it is open (a page's dialog is in a window of its own), null while it is not: Radix tells
 * of a press outside at its click, by when a popover that the press closed has gone, so whether one was
 * open is noted as the press begins. `toaster` is where the host's toasts are in that document (a
 * selector), or null when none can be there: a press on a toast is not one on the backdrop (pressedIn).
 */
export function useContentDismiss(
  request: DialogRoot["request"] | undefined,
  at: () => CloseAt,
  doc: Document | null,
  toaster: string | null,
  own: Partial<ContentDismiss> = {},
): ContentDismiss {
  const latest = React.useRef({ request, at })
  React.useLayoutEffect(() => {
    latest.current = { request, at }
  })
  // Its Escape, for a dialog under it that Radix still takes for the top one (escapeAbove).
  const escapeRef = React.useRef<(e: KeyboardEvent) => void>(() => undefined)
  React.useLayoutEffect(() => {
    const { content } = latest.current.at()
    if (!doc || !content) return
    escapes.set(content, (e) => {
      escapeRef.current(e)
    })
    return () => {
      escapes.delete(content)
    }
  })
  const layerAtPress = React.useRef(false)
  React.useEffect(() => {
    if (!doc) return
    const press = () => {
      const { content } = latest.current.at()
      layerAtPress.current = !!content && layerOpen(content)
    }
    doc.addEventListener("pointerdown", press, true)
    return () => {
      doc.removeEventListener("pointerdown", press, true)
    }
  }, [doc])
  /** Focus going out: Radix calls onInteractOutside for it too. */
  const [focusOut] = React.useState(() => new WeakSet<Event>())
  // Made as a handler calls it: it reads the content, which is not there while rendering.
  const dismiss = () =>
    dialogDismiss(
      (reason, where) => {
        latest.current.request?.(reason, where)
      },
      () => latest.current.at(),
      () => layerAtPress.current,
    )
  const escape = (e: KeyboardEvent) => {
    own.onEscapeKeyDown?.(e)
    if (!e.defaultPrevented) dismiss().escape(e)
  }
  React.useLayoutEffect(() => {
    escapeRef.current = escape
  })
  return {
    onEscapeKeyDown: (e) => {
      const above = escapeAbove(latest.current.at().content ?? null, e.target)
      if (above) {
        above(e)
        e.preventDefault()
        return
      }
      escape(e)
    },
    onFocusOutside: (e) => {
      focusOut.add(e)
      own.onFocusOutside?.(e)
    },
    onInteractOutside: (e) => {
      // The caller's first: it may keep a press from closing it.
      own.onInteractOutside?.(e)
      if (e.defaultPrevented) return
      if (focusOut.has(e) || !mainPress(e.detail.originalEvent) || pressedIn(e.target, toaster)) e.preventDefault()
      else dismiss().outside(e)
    },
  }
}

/**
 * Whether a press outside was on a toast (`toaster`, the host's), which floats over the dialog and is
 * no part of its backdrop: the press was meant for the toast. Its × or its button leaves the dialog
 * open, with what was typed in it.
 */
function pressedIn(target: EventTarget | null, toaster: string | null): boolean {
  return toaster !== null && target instanceof Element && target.closest(toaster) !== null
}

/**
 * Whether a press outside is one that closes: the main button's, without Control. The right button and
 * Control with the main one are the secondary click, and the middle button is no click on the dialog's
 * empty space either. Radix's modal Content keeps the first two from closing, its non-modal one none.
 */
export function mainPress(e: object): boolean {
  const { button = 0, ctrlKey = false } = e as { button?: number; ctrlKey?: boolean }
  return button === 0 && !ctrlKey
}

/**
 * Names the dialog by the title of the step that shows: each DialogTitle has an id of its own, and the
 * others are in an inert step.
 */
export function shownTitleId(content: HTMLElement): string | undefined {
  const title = Array.from(content.querySelectorAll<HTMLElement>("[data-slot=dialog-title]")).find((t) => !t.closest("[inert]"))
  return title?.id || undefined
}

/** shownTitleId, written on it: for a host that draws the element itself (the page's). */
export function nameByShownTitle(content: HTMLElement): void {
  const id = shownTitleId(content)
  if (id) content.setAttribute("aria-labelledby", id)
}

/** nameByShownTitle after every render of the dialog's content. A caller's own aria-labelledby stays. */
export function useShownTitle(content: React.RefObject<HTMLElement | null>, given?: string): void {
  React.useLayoutEffect(() => {
    if (content.current && given === undefined) nameByShownTitle(content.current)
  })
}
