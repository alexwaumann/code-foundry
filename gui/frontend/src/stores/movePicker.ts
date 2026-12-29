/**
 * The move picker (components/thread/MovePicker.tsx): a popover under a No project
 * thread's header crumb that moves the thread into a project or a workspace. This store
 * says which thread's picker is open and which moves this window has sent and not heard
 * back from; Move invokes thread.move. The palette reaches it through thread.move
 * (keys/bindings.ts), a call of thread.move with ask through ShowView "thread.move"
 * (stores/views.ts), the menus through openMovePicker. For a thread with a project the same row
 * opens the palette's Run In page (openThreadPicker). The ask's caller hears the move made there,
 * or declined when the picker closes without one (stores/askedDialog).
 */
import { create } from "zustand";
import { notify } from "@/lib/notify";
import { canMove } from "@/lib/move";
import { canRunElsewhere } from "@/lib/threadRow";
import { runCommandForResult } from "./commands";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, type AskedDialog } from "./askedDialog";
import { useProjectsStore } from "./projects";
import { getUiContext } from "./context";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { useWorkspacesStore } from "./workspaces";

export const MOVE_COMMAND = "thread.move";

interface MovePickerState {
  /** The thread whose picker is open under its crumb; null when none is. */
  open: string | null;
  /** Moves sent from this window and not answered yet: thread id → where it goes, by name (the crumb's "Moving to …" until the thread's pending_move arrives). */
  sending: Readonly<Record<string, string>>;
  /** The filter a picker starts with: the project a call of thread.move with ask gave. */
  query: string;
  /** The caller's ask that waits for the move picked for askedThread, in the popover or Run In (runIn). */
  asked: AskedDialog | null;
  askedThread: string;
  runIn: boolean;
}

export const useMovePickerStore = create<MovePickerState>()(() => ({ open: null, sending: {}, query: "", asked: null, askedThread: "", runIn: false }));

/** What a call of thread.move with ask gave the picker. */
export interface MoveAsk {
  query?: string | undefined;
  asked?: AskedDialog | null;
}

/**
 * The filter a picker starts with for a call's project: a page gives ids, which the filter does
 * not match, so the name of the project or workspace that the window knows by that id.
 */
export function moveQuery(ref: string | undefined): string {
  if (!ref) return "";
  return useProjectsStore.getState().byId[ref]?.name ?? useWorkspacesStore.getState().byId[ref]?.name ?? ref;
}

/**
 * Why neither picker opens for a thread that the daemon let a call ask about (thread.move's
 * dialog params refuse what it knows): what only this window knows.
 */
export function whyNoThreadPicker(threadId: string): string {
  if (!useThreadsStore.getState().byId[threadId]) return "the window does not list that thread yet";
  if (threadId in useMovePickerStore.getState().sending) return "a move of the thread from this window is on its way";
  return "the window offers no picker for that thread";
}

/**
 * The move that a caller's ask waited for was refused: the picker opens again for the ask, so that
 * the user can pick again, or the caller hears that it could not.
 */
export function reopenAfterRefusal(threadId: string, asked: AskedDialog): void {
  if (!openThreadPicker(threadId, { asked })) couldNotShow(asked, "the move was refused, and the picker could not open again: " + whyNoThreadPicker(threadId));
}

/** Whether a picker for a thread is open: the popover, or the palette's Run In page. */
export function threadPickerOpen(): boolean {
  const ui = useUiStore.getState();
  return useMovePickerStore.getState().open !== null || (ui.palette.open && ui.palette.page === "runin");
}

/** Hands the picker an ask (or none: the user's own), answering the one it had as declined. */
function takeAsk(threadId: string, runIn: boolean, { query = "", asked = null }: MoveAsk): void {
  declineMoveAsk();
  useMovePickerStore.setState({ query, asked, askedThread: asked ? threadId : "", runIn });
  onAskedClose(asked, () => {
    if (useMovePickerStore.getState().asked !== asked) return;
    useMovePickerStore.setState({ asked: null, askedThread: "" });
    if (runIn) useUiStore.getState().closePalette(true);
    else closeMovePicker(threadId);
  });
  if (asked && runIn) watchRunIn();
}

/** The picker closed without a move: a caller's ask hears declined. */
function declineMoveAsk(): void {
  const { asked } = useMovePickerStore.getState();
  if (!asked) return;
  useMovePickerStore.setState({ asked: null, askedThread: "" });
  answerAsked(asked, "declined");
}

/**
 * The ask the move of threadId answers, taken from the picker so that its closing is no
 * decline: the arguments that make the run of thread.move its answer.
 */
export function takeMoveAsk(threadId: string): AskedDialog | null {
  const { asked, askedThread } = useMovePickerStore.getState();
  if (!asked || askedThread !== threadId) return null;
  useMovePickerStore.setState({ asked: null, askedThread: "" });
  return asked;
}

let watchingRunIn = false;

/** Run In is a page of the palette, which closes it in many ways: each is a decline of its ask. */
function watchRunIn(): void {
  if (watchingRunIn) return;
  watchingRunIn = true;
  useUiStore.subscribe((ui, before) => {
    const s = useMovePickerStore.getState();
    const was = before.palette.open && before.palette.page === "runin";
    const is = ui.palette.open && ui.palette.page === "runin" && ui.palette.threadId === s.askedThread;
    if (s.asked && s.runIn && was && !is) declineMoveAsk();
  });
}

/**
 * Whether the picker may open for the thread now (lib/move canMove over the stores), and
 * this window is not still waiting on a move it sent for it (the daemon's pending_move may
 * not have arrived yet: a second Move would be refused as already moving).
 */
export function canMoveThread(threadId: string): boolean {
  return !(threadId in useMovePickerStore.getState().sending) && canMove(useThreadsStore.getState().byId[threadId], useProjectsStore.getState());
}

/**
 * Opens the picker under the thread's crumb, selecting the thread first when the window
 * shows something else (its prompt does not take the keyboard: the picker's filter
 * does). Deferred two frames so a menu or the palette that asked finishes closing and
 * handing focus back before the popover takes it (a focus landing outside would close it).
 * False when the thread cannot move (canMove), so a command falls back to its default.
 */
export function openMovePicker(threadId: string, ask: MoveAsk = {}): boolean {
  if (!canMoveThread(threadId)) return false;
  const ui = useUiStore.getState();
  if (ui.selection.kind !== "thread" || ui.selection.id !== threadId) ui.select({ kind: "thread", id: threadId });
  takeAsk(threadId, false, ask);
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (canMoveThread(threadId)) useMovePickerStore.setState({ open: threadId });
      else if (takeMoveAsk(threadId)) couldNotShow(ask.asked ?? null, "the thread could no longer move when its picker was to open");
    });
  });
  return true;
}

/**
 * Opens the "Run in…" picker (a page of the palette) for a thread with somewhere else to run
 * (lib/threadRow canRunElsewhere). False otherwise, so the command falls back to its default
 * presentation.
 */
export function openRunInPicker(threadId: string, ask: MoveAsk = {}): boolean {
  if (!canRunElsewhere(useThreadsStore.getState().byId[threadId])) return false;
  const ui = useUiStore.getState();
  const returnTo = ui.palette.open ? ui.palette.returnTo : ui.focus;
  // Deferred: picked inside the palette, the palette closes after the presenter runs.
  queueMicrotask(() => {
    useUiStore.getState().openRunInPicker(threadId, returnTo);
    takeAsk(threadId, true, ask);
  });
  return true;
}

/**
 * thread.move's picker, from the palette or an ask: the one that fits the thread, the move
 * picker for one without a project, else Run In. False when neither takes it.
 */
export function openThreadPicker(threadId: string, ask: MoveAsk = {}): boolean {
  return openMovePicker(threadId, ask) || openRunInPicker(threadId, ask);
}

/**
 * Asks the thread's prompt for the keyboard (ui promptFocusSeq, as focusPromptAfterMenu
 * does) when the window shows the thread. The crumb's trigger and its popover unmount
 * together while the thread moves, so Radix has nowhere to hand focus back.
 */
export function focusMovedThreadPrompt(threadId: string): void {
  const sel = useUiStore.getState().selection;
  if (sel.kind === "thread" && sel.id === threadId) useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
}

/** Whether the keyboard is nowhere: focus fell to the body (or no element has it). */
export function focusDropped(): boolean {
  const a = typeof document === "undefined" ? null : document.activeElement;
  return a === null || a === document.body;
}

/** The mounted pickers (thread headers) per thread. */
const held = new Map<string, number>();

/**
 * A thread's picker is mounted (its header is drawn). The returned release closes the thread's
 * picker a frame later unless a picker for it is mounted again by then: a header remounting
 * as the thread's tab draws keeps an opening asked for meanwhile.
 */
export function holdMovePicker(threadId: string): () => void {
  held.set(threadId, (held.get(threadId) ?? 0) + 1);
  return () => {
    const n = (held.get(threadId) ?? 1) - 1;
    if (n > 0) held.set(threadId, n);
    else held.delete(threadId);
    requestAnimationFrame(() => {
      if (!held.has(threadId)) closeMovePicker(threadId);
    });
  };
}

export function closeMovePicker(threadId?: string): void {
  const { open, runIn } = useMovePickerStore.getState();
  if (open !== null && (threadId === undefined || open === threadId) && !runIn) declineMoveAsk();
  useMovePickerStore.setState((s) => (threadId === undefined || s.open === threadId ? { open: null } : s));
}

/**
 * Moves the thread: hands the keyboard to the thread's prompt, closes the picker, shows
 * "Moving to <name>…" in the crumb until the daemon answers (its pending_move takes over
 * from there), then invokes thread.move with `args` (lib/move moveArgs). A refusal is the
 * usual failure toast with the daemon's words and the thread stays where it was; the
 * prompt takes the keyboard back if it fell to the body meanwhile. The daemon's collision
 * hints are toasted as warnings, as after a new thread. Resolves whether the call succeeded.
 */
export async function moveThread(threadId: string, args: Record<string, string>, name: string): Promise<boolean> {
  focusMovedThreadPrompt(threadId);
  // With a caller's ask, this run is its answer; a refused one opens the picker again for it.
  const asked = takeMoveAsk(threadId);
  useMovePickerStore.setState((s) => ({ open: s.open === threadId ? null : s.open, sending: { ...s.sending, [threadId]: name } }));
  try {
    const res = await runCommandForResult(MOVE_COMMAND, { ...args, ...askedArgs(asked) }, { ctx: getUiContext({ kind: "thread", id: threadId }), quiet: true });
    for (const w of res?.warnings ?? []) notify({ level: "warning", title: "Moved with a warning", description: w });
    if (res === null && focusDropped()) focusMovedThreadPrompt(threadId);
    // After the finally below, once the thread is no longer sending and can move again.
    if (res === null && asked) {
      queueMicrotask(() => {
        reopenAfterRefusal(threadId, asked);
      });
    }
    return res !== null;
  } finally {
    // An opening asked for meanwhile (openMovePicker from a menu or the CLI) does not pop
    // the popover open by itself once the crumb is a trigger again.
    useMovePickerStore.setState((s) => {
      const { [threadId]: _done, ...rest } = s.sending;
      return { sending: rest, open: s.open === threadId ? null : s.open };
    });
  }
}
