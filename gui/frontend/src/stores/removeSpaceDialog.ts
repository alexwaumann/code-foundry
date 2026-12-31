/**
 * The remove space dialog (components/shell/RemoveSpaceDialog.tsx): which space it removes.
 * The dialog runs space.remove itself; it adds no user action of its own. space.remove with ask
 * opens it too, on what the call gave, and its run answers that caller (stores/askedDialog).
 */
import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import { answerAsked, onAskedClose, type AskedDialog } from "./askedDialog";
import { useLayoutStore } from "./layout";
import { spaceByRef } from "./unheldGuards";

interface RemoveSpaceDialogState {
  /** The space asked about; "" when the dialog is closed. */
  spaceId: string;
  /** Incremented on every open, so the dialog's choices start fresh. */
  seq: number;
  /** What the call that opened it gave for the space's threads: where they move, or archive. */
  given: RemoveSpaceGiven;
  /** The caller's ask that waits for the dialog. */
  asked: AskedDialog | null;
}

/** What a call of space.remove with ask gave the dialog. */
export interface RemoveSpaceGiven {
  to?: string;
  archive?: boolean;
}

export const useRemoveSpaceDialogStore = create<RemoveSpaceDialogState>()(() => ({ spaceId: "", seq: 0, given: {}, asked: null }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(useRemoveSpaceDialogStore, (s) => s.spaceId !== "");

/**
 * Opens the dialog for a space, after the menu that asked has closed and handed back the focus.
 * False for a space that the window's layout does not have.
 */
export function openRemoveSpaceDialog(spaceId: string, { asked = null, ...given }: RemoveSpaceGiven & { asked?: AskedDialog | null } = {}): boolean {
  if (!useLayoutStore.getState().spaces[spaceId]) return false;
  queueMicrotask(() => {
    // An ask it was open for is answered: the user opened it for something else.
    declineRemoveSpaceAsk();
    useRemoveSpaceDialogStore.setState((s) => ({ spaceId, seq: s.seq + 1, given, asked }));
    onAskedClose(asked, () => {
      if (useRemoveSpaceDialogStore.getState().asked === asked) useRemoveSpaceDialogStore.setState({ spaceId: "", asked: null });
    });
  });
  return true;
}

/**
 * Remove Space from the palette or a key: the dialog that its tab's menu opens, on the space the call
 * names (an id, a unique id suffix or its name; default: the current one), so that the user is asked
 * one way wherever they start. False for the last space or one the window does not have: the daemon
 * then refuses as it does.
 */
export function presentRemoveSpace(args: Readonly<Record<string, string>> = {}): boolean {
  const layout = useLayoutStore.getState();
  if (layout.spaceOrder.length < 2) return false;
  const spaceId = args.space ? spaceByRef(args.space, layout) : layout.currentSpaceId;
  const to = args.to ? spaceByRef(args.to, layout) : "";
  return spaceId !== "" && openRemoveSpaceDialog(spaceId, { ...(to && { to }), ...(args.archive === "true" && { archive: true }) });
}

/** Closes the dialog: Cancel, Escape or a click outside, which a caller's ask hears as declined. */
export function closeRemoveSpaceDialog(): void {
  declineRemoveSpaceAsk();
  useRemoveSpaceDialogStore.setState({ spaceId: "" });
}

/** The dialog's own space.remove ran: the caller's ask had its answer from that run. */
export function finishRemoveSpaceDialog(asked: AskedDialog | null): void {
  if (useRemoveSpaceDialogStore.getState().asked === asked) useRemoveSpaceDialogStore.setState({ asked: null });
  useRemoveSpaceDialogStore.setState({ spaceId: "" });
}

function declineRemoveSpaceAsk(): void {
  const { asked } = useRemoveSpaceDialogStore.getState();
  if (!asked) return;
  useRemoveSpaceDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}
