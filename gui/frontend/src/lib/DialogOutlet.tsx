import * as React from "react"
import { DialogRootContext, OpenedDialogContext, type DialogOptions, type OpenedDialog } from "@/lib/dialogFrame"
import type { DialogCancelReason } from "@/lib/dialogResult"
import { opened, openedDialogs, type OpenedEntry } from "@/lib/openDialog"

/** The props of a host's Dialog that an outlet sets (components/ui/dialog.tsx). */
export type HostDialog = React.ComponentType<
  DialogOptions & { open: boolean; onOpenChange: (open: boolean, reason?: DialogCancelReason) => void; children: React.ReactNode }
>

/**
 * Draws the dialogs that calls opened (lib/openDialog.ts), each in the host's `Dialog`: one outlet
 * in a document (the app's: components/dialog/AppDialogOutlet.tsx). An outlet that goes ends those it
 * drew (`owner-gone`).
 */
export function DialogOutlet({ Dialog }: { Dialog: HostDialog }) {
  const list = React.useSyncExternalStore(openedDialogs.subscribe, openedDialogs.getState)
  return list.map((entry) => <Opened key={entry.key} entry={entry} Dialog={Dialog} />)
}

function Opened({ entry, Dialog }: { entry: OpenedEntry; Dialog: HostDialog }) {
  const { key } = entry
  const heard = React.useMemo<OpenedDialog>(
    () => ({
      element: (el) => {
        opened.element(key, el)
      },
      failed: (error) => {
        opened.failed(key, error)
      },
    }),
    [key],
  )
  React.useEffect(() => {
    opened.drawn(key)
    return () => {
      opened.undrawn(key)
    }
  }, [key])
  return (
    <OpenedDialogContext.Provider value={heard}>
      <Dialog
        {...entry.options}
        open={entry.open}
        onOpenChange={(open, reason) => {
          if (!open) opened.closed(key, reason ?? "close")
        }}
      >
        <Body entry={entry} />
      </Dialog>
    </OpenedDialogContext.Provider>
  )
}

function Body({ entry }: { entry: OpenedEntry }) {
  const { key } = entry
  const request = React.useContext(DialogRootContext)?.request ?? null
  React.useLayoutEffect(() => {
    opened.closer(key, request)
  }, [key, request])
  const [answer] = React.useState(() => ({
    resolve: (data: unknown) => {
      opened.resolved(key, data)
    },
    cancel: () => {
      opened.cancel(key)
    },
  }))
  const Render = entry.definition.render
  return <Render props={entry.props} resolve={answer.resolve} cancel={answer.cancel} />
}
