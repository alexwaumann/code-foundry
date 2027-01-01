/**
 * What a dialog is, apart from how it is opened (./openDialog.ts): what defineDialog makes, what its
 * render is given and what a caller may ask of it. A page's library exports these beside an
 * openDialog of its own (pagelib/openDialog.ts), and its declarations stand in one scope
 * (scripts/pluginTypes.ts), so the app's openDialog stays out of this file.
 */
import type { ReactNode } from "react"
import type { DialogOptions } from "@/lib/dialogFrame"

/** What a dialog checks of its own before it closes, and whether it still shows: beside defineDialog, where its dialogs are written. */
export { useBeforeClose, useDialogShown, type BeforeClose } from "@/lib/dialogFrame"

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
