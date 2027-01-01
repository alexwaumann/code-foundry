/**
 * A dialog that a call opens and that answers it: defineDialog says what it draws, openDialog shows
 * it and gives its result (lib/dialogResult.ts). It knows no host: where it is drawn is the outlet's
 * (lib/DialogOutlet.tsx), which draws each in its host's Dialog (the app's:
 * components/dialog/AppDialogOutlet.tsx; a page's: pagelib/openDialog.ts, which mounts one by
 * itself). Underneath it is that declarative Dialog, with its one close path (lib/dialogFrame.ts):
 * its result settles once, whatever comes first.
 *
 *   const Rename = defineDialog<{ name: string }, string>(RenameDialog)
 *   function RenameDialog({ props, resolve, cancel }: DialogRenderProps<{ name: string }, string>) {
 *     const [name, setName] = useState(props.name)
 *     return <DialogContent>…<DialogButton main onClick={() => resolve(name)}>Rename</DialogButton></DialogContent>
 *   }
 *   const r = await openDialog(Rename, { name }, { position: "center" })
 *   if (r.status === "resolved") rename(r.data)
 *
 * What is not the user's answer rejects with a DialogError: the same dialog open already (`busy`,
 * and that one gets the keyboard), no definition (`invalid`), and a page's that could not show: the
 * app refused it (`refused`: the page is not in front, or one of the app's dialogs shows) or no
 * window opened (`no-window`, also when its page went before it showed). A signal that aborts
 * takes it back (cancelled, `aborted`); its owner going away once it showed (its page or outlet
 * went) is cancelled with `owner-gone`.
 */
import type { ReactNode } from "react"
import { focusFirstField, type DialogOptions } from "@/lib/dialogFrame"
import { DialogError, dialogSettler, type DialogCancelReason, type DialogResult, type DialogSettler } from "@/lib/dialogResult"

/** What a dialog checks of its own before it closes: beside defineDialog, where its dialogs are written. */
export { useBeforeClose, type BeforeClose } from "@/lib/dialogFrame"

/** What a dialog's render is given. */
export interface DialogRenderProps<P, R> {
  /** What openDialog was given for it, as it was then. */
  props: P
  /** Answers with data, and closes: no onBeforeClose is asked. */
  resolve: (data: R) => void
  /** Closes without an answer, as its row's Cancel does: through the close path (reason "cancel"), so onBeforeClose is asked. */
  cancel: () => void
}

/** A dialog that openDialog shows, made by defineDialog. */
export interface DialogDefinition<P, R> {
  /** A component: it may use hooks. */
  readonly render: (args: DialogRenderProps<P, R>) => ReactNode
}

/** A dialog for openDialog: `render`, a component, draws its DialogContent with what it was opened with and the ways to answer. */
export function defineDialog<P = void, R = void>(render: (args: DialogRenderProps<P, R>) => ReactNode): DialogDefinition<P, R> {
  return Object.freeze({ render })
}

export interface OpenDialogOptions extends DialogOptions {
  /** Takes it back: it closes at once, and the result is cancelled with `aborted`. */
  signal?: AbortSignal
}

/** One dialog that a call opened, from its opening until it has gone. */
export interface OpenedEntry {
  readonly key: number
  readonly definition: DialogDefinition<unknown, unknown>
  readonly props: unknown
  readonly options: DialogOptions
  /** It shows: false once it has its result, while it is drawn closing. */
  readonly open: boolean
}

/** What of an entry changes without a new render. */
interface EntryLive {
  settler: DialogSettler<unknown>
  /** The element it is drawn in, as its host says (OpenedDialogContext). */
  element: HTMLElement | null
  /** It has shown: its owner going before that is a window that did not open. */
  shown: boolean
  /** Its root's close path, once it is drawn. */
  request: ((reason: DialogCancelReason) => void) | null
  /** The outlets that draw it now. */
  outlets: number
  /** Stops listening to its signal, and its timer. */
  stop: () => void
}

let entries: readonly OpenedEntry[] = []
const lives = new Map<number, EntryLive>()
const listeners = new Set<() => void>()
function publish(next: readonly OpenedEntry[]): void {
  entries = next
  for (const listener of listeners) listener()
}

/** The dialogs that calls opened: for their outlet, and for the app, whose questions wait while one shows. */
export const openedDialogs = {
  getState: (): readonly OpenedEntry[] => entries,
  subscribe: (listener: () => void): (() => void) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
}

/** Whether one of them shows. */
export function dialogShows(list: readonly OpenedEntry[]): boolean {
  return list.some((e) => e.open)
}

let seq = 0

/** How long one that closed stays drawn at most, for its exit: its host's word that it has gone comes sooner. */
const EXIT_MS = 500

/**
 * Shows the dialog with `props`, and gives what it answered, or why it has no answer. The same
 * definition open already rejects with `busy`, and the one open gets the keyboard.
 */
export function openDialog<P, R>(definition: DialogDefinition<P, R>, props: P, options: OpenDialogOptions = {}): Promise<DialogResult<R>> {
  if (typeof (definition as Partial<DialogDefinition<P, R>> | null)?.render !== "function") {
    return Promise.reject(new DialogError("invalid", "openDialog takes a dialog that defineDialog made"))
  }
  const open = entries.find((e) => e.definition === (definition as unknown) && e.open)
  if (open) {
    giveKeyboard(lives.get(open.key)?.element ?? null)
    return Promise.reject(new DialogError("busy", "that dialog is open already"))
  }
  const { signal, ...dialog } = options
  const settler = dialogSettler<R>()
  if (signal?.aborted) {
    settler.cancel("aborted")
    return settler.result
  }
  const key = ++seq
  const onAbort = () => {
    abort(key)
  }
  signal?.addEventListener("abort", onAbort, { once: true })
  lives.set(key, {
    settler: settler as DialogSettler<unknown>,
    element: null,
    shown: false,
    request: null,
    outlets: 0,
    stop: () => {
      signal?.removeEventListener("abort", onAbort)
    },
  })
  publish([...entries, { key, definition: definition as unknown as DialogDefinition<unknown, unknown>, props, options: dialog, open: true }])
  return settler.result
}

/** The open one's keyboard, when it is not in it already. */
function giveKeyboard(el: HTMLElement | null): void {
  if (el?.isConnected && !el.contains(el.ownerDocument.activeElement)) focusFirstField(el)
}

const find = (key: number) => entries.find((e) => e.key === key)

function remove(key: number): void {
  lives.get(key)?.stop()
  lives.delete(key)
  if (find(key)) publish(entries.filter((e) => e.key !== key))
}

/** It has its result: drawn while it closes, then gone. */
function closed(key: number): void {
  const entry = find(key)
  const live = lives.get(key)
  if (!entry?.open || !live) return
  live.stop()
  if (!live.element) {
    remove(key)
    return
  }
  const timer = setTimeout(() => {
    remove(key)
  }, EXIT_MS)
  live.stop = () => {
    clearTimeout(timer)
  }
  publish(entries.map((e) => (e === entry ? { ...e, open: false } : e)))
}

function abort(key: number): void {
  const live = lives.get(key)
  if (!live || live.settler.settled) return
  // Its close path closes it at once, asking nothing; one not drawn yet is only taken out.
  if (live.request) live.request("aborted")
  else opened.closed(key, "aborted")
}

/** What the outlet that draws an entry (lib/DialogOutlet.tsx) tells of it. */
export const opened = {
  /** Its host's element as it shows, null once it has gone (OpenedDialogContext). */
  element(key: number, el: HTMLElement | null): void {
    const live = lives.get(key)
    if (!live) return
    live.element = el
    if (el) live.shown = true
    // Gone once its exit is over.
    if (!el && find(key)?.open === false) remove(key)
  },
  /** Its root's close path, for cancel() and a signal. */
  closer(key: number, request: ((reason: DialogCancelReason) => void) | null): void {
    const live = lives.get(key)
    if (live) live.request = request
  },
  /** Its root closed it, saying why: its owner going before it ever showed is a window that did not open. */
  closed(key: number, reason: DialogCancelReason): void {
    const live = lives.get(key)
    if (!live) return
    const settled = reason === "owner-gone" && !live.shown ? live.settler.fail(new DialogError("no-window", "the dialog had no window to show in")) : live.settler.cancel(reason)
    if (settled) closed(key)
  },
  /** Its host could not show it: why (a page's: refused, no-window). */
  failed(key: number, error: DialogError): void {
    if (lives.get(key)?.settler.fail(error)) closed(key)
  },
  /** Its render answered. */
  resolved(key: number, data: unknown): void {
    if (lives.get(key)?.settler.resolve(data)) closed(key)
  },
  /** Its render's cancel(): the close path, as the row's Cancel. */
  cancel(key: number): void {
    lives.get(key)?.request?.("cancel")
  },
  /** An outlet draws it. */
  drawn(key: number): void {
    const live = lives.get(key)
    if (live) live.outlets++
  },
  /** An outlet no longer draws it: with none left, its owner has gone. */
  undrawn(key: number): void {
    const live = lives.get(key)
    if (!live) return
    live.outlets--
    // React draws a component twice as it mounts in development: only an outlet that stays gone ends it.
    queueMicrotask(() => {
      if (live.outlets > 0) return
      live.settler.cancel("owner-gone")
      remove(key)
    })
  },
}
