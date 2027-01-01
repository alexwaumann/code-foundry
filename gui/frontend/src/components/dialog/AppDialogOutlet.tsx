import { Dialog } from "@/components/ui/dialog";
import { DialogOutlet } from "@/lib/DialogOutlet";
import { dialogShows, openedDialogs } from "@/lib/openDialog";
import { registerOwnDialog } from "@/stores/confirm";

// They are the app's own dialogs: a page's or a thread's question waits while one shows.
registerOwnDialog(openedDialogs, dialogShows);

/** Where the app draws the dialogs that a call opened (lib/openDialog.ts), each in its Dialog: once, in App.tsx. */
export function AppDialogOutlet() {
  return <DialogOutlet Dialog={Dialog} />;
}
