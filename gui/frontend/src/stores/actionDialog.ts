/**
 * The action editor (components/actions/ActionDialog.tsx) and the failed setup run's
 * output (components/actions/ActionRunDialog.tsx): which one is open and for what. The
 * dialogs save and delete through the action.add / action.edit / action.remove registry
 * commands (stores/actionActions.ts); they add no user action of their own.
 */
import { create } from "zustand";
import { registerOwnDialog } from "./confirm";
import type { ActionDraft } from "@/lib/actions";
import { answerAsked, onAskedClose, type AskedDialog } from "./askedDialog";

/**
 * What a call of action.add or action.edit with ask gave, which the editor starts with. The
 * editor does not show the mode (it makes terminal runs), and saves the one given as it is.
 */
export type GivenAction = Partial<ActionDraft> & { mode?: string };

export type ActionEditorTarget = (
  /** A new action for project `projectId`; `from` words the description (a thread's header or the Projects page). */
  | { mode: "new"; projectId: string; from: "thread" | "projects" }
  /** An existing action. */
  | { mode: "edit"; actionId: string; projectId: string; from: "thread" | "projects" }
) & { given?: GivenAction };

interface ActionDialogState {
  editor: ActionEditorTarget | null;
  /** The caller's ask that waits for the editor (stores/askedDialog). */
  asked: AskedDialog | null;
  /** The failed setup run whose output is showing (a toast's Open), by run id, and its action's name. */
  runId: string | null;
  runName: string;
  /** Incremented on every open, so a dialog's body starts fresh. */
  seq: number;
}

export const useActionDialogStore = create<ActionDialogState>()(() => ({ editor: null, asked: null, runId: null, runName: "", seq: 0 }));
// A page's guarded question waits while it is open, as for the app's other dialogs.
registerOwnDialog(useActionDialogStore, (s) => s.editor !== null);

/**
 * Opens the editor. Deferred, so the menu that picked "New action…" or a pencil finishes
 * closing (and handing focus back) before the dialog takes it.
 */
export function openActionEditor(target: ActionEditorTarget, asked: AskedDialog | null = null): void {
  queueMicrotask(() => {
    declineActionAsk();
    useActionDialogStore.setState((s) => ({ editor: target, asked, seq: s.seq + 1 }));
    onAskedClose(asked, () => {
      if (useActionDialogStore.getState().asked === asked) useActionDialogStore.setState({ editor: null, asked: null });
    });
  });
}

/** Closes the editor; a caller that waits for it hears that the user closed it (declined). */
export function closeActionEditor(): void {
  declineActionAsk();
  useActionDialogStore.setState({ editor: null });
}

/** The editor's save was the answer to the caller that waits: closing it then declines nothing. */
export function answeredActionAsk(asked: AskedDialog | null): void {
  if (asked && useActionDialogStore.getState().asked === asked) useActionDialogStore.setState({ asked: null });
}

function declineActionAsk(): void {
  const { asked } = useActionDialogStore.getState();
  if (!asked) return;
  useActionDialogStore.setState({ asked: null });
  answerAsked(asked, "declined");
}

export function openActionRunOutput(runId: string, runName: string): void {
  useActionDialogStore.setState((s) => ({ runId, runName, seq: s.seq + 1 }));
}

export function closeActionRunOutput(): void {
  useActionDialogStore.setState({ runId: null });
}
