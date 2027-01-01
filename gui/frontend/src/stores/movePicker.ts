/**
 * What the move picker (components/thread/openMovePicker.ts) and the palette's Run In page
 * (components/palette/RunInPicker.tsx) share that outlives them: the moves this window has sent and
 * not heard back from, and thread.move itself. Run In is a page of the palette, not a dialog that
 * openDialog shows, so what a call of thread.move gave it (the filter, and the caller's ask that
 * waits for the run picked there) is kept here; the move picker has it as its props.
 */
import { create } from "zustand";
import { notify } from "@/lib/notify";
import { canMove } from "@/lib/move";
import { canRunElsewhere } from "@/lib/threadRow";
import { runCommandForResult } from "./commands";
import { answerAsked, askedArgs, onAskedClose, type AskedDialog } from "./askedDialog";
import { useProjectsStore } from "./projects";
import { getUiContext } from "./context";
import { useThreadsStore } from "./threads";
import { useUiStore } from "./ui";
import { useWorkspacesStore } from "./workspaces";

export const MOVE_COMMAND = "thread.move";

/** What a call of thread.move gave the palette's Run In page for a thread. */
interface RunInAsk {
  threadId: string;
  /** The filter it starts with: the project the call gave. */
  query: string;
  /** The caller's ask that waits for the run picked there; null for none. */
  asked: AskedDialog | null;
}

interface MovePickerState {
  /** Moves sent from this window and not answered yet: thread id → where it goes, by name (the crumb's "Moving to …" until the thread's pending_move arrives). */
  sending: Readonly<Record<string, string>>;
  /** What Run In was last opened with. */
  runIn: RunInAsk | null;
}

export const useMovePickerStore = create<MovePickerState>()(() => ({ sending: {}, runIn: null }));

/** What a call of thread.move with ask gave a picker. */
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

/** Whether the palette shows Run In. */
export function runInOpen(): boolean {
  const { palette } = useUiStore.getState();
  return palette.open && palette.page === "runin";
}

/** Run In's ask closed without a run: its caller hears declined. */
function declineRunInAsk(): void {
  const ask = useMovePickerStore.getState().runIn;
  if (!ask?.asked) return;
  useMovePickerStore.setState({ runIn: { ...ask, asked: null } });
  answerAsked(ask.asked, "declined");
}

/**
 * The ask that the run picked in Run In for threadId answers, taken from it so that the palette
 * closing is no decline: the arguments that make the run of thread.move its answer.
 */
export function takeRunInAsk(threadId: string): AskedDialog | null {
  const ask = useMovePickerStore.getState().runIn;
  if (!ask?.asked || ask.threadId !== threadId) return null;
  useMovePickerStore.setState({ runIn: { ...ask, asked: null } });
  return ask.asked;
}

let watchingRunIn = false;

/** Run In is a page of the palette, which closes it in many ways: each is a decline of its ask. */
function watchRunIn(): void {
  if (watchingRunIn) return;
  watchingRunIn = true;
  useUiStore.subscribe((ui, before) => {
    const ask = useMovePickerStore.getState().runIn;
    const was = before.palette.open && before.palette.page === "runin";
    const is = ui.palette.open && ui.palette.page === "runin" && ui.palette.threadId === ask?.threadId;
    if (ask?.asked && was && !is) declineRunInAsk();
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
 * Opens the "Run in…" picker (a page of the palette) for a thread with somewhere else to run
 * (lib/threadRow canRunElsewhere), with what a call gave it. False otherwise, so the command falls
 * back to its default presentation.
 */
export function openRunInPicker(threadId: string, { query = "", asked = null }: MoveAsk = {}): boolean {
  if (!canRunElsewhere(useThreadsStore.getState().byId[threadId])) return false;
  const ui = useUiStore.getState();
  const returnTo = ui.palette.open ? ui.palette.returnTo : ui.focus;
  // Deferred: picked inside the palette, the palette closes after the presenter runs.
  queueMicrotask(() => {
    useUiStore.getState().openRunInPicker(threadId, returnTo);
    // An ask it was open for is answered: the user opened it for something else.
    declineRunInAsk();
    useMovePickerStore.setState({ runIn: { threadId, query, asked } });
    onAskedClose(asked, () => {
      if (useMovePickerStore.getState().runIn?.asked !== asked) return;
      useMovePickerStore.setState({ runIn: null });
      useUiStore.getState().closePalette(true);
    });
    if (asked) watchRunIn();
  });
  return true;
}

/**
 * Asks the thread's prompt for the keyboard (ui promptFocusSeq, as focusPromptAfterMenu
 * does) when the window shows the thread. The crumb's trigger unmounts while the thread
 * moves, so the keyboard in it has nowhere to go back to.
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

/** The mounted crumbs (thread headers) per thread. */
const held = new Map<string, number>();
/** How the open move picker of a thread closes when its header has gone. */
const closers = new Map<string, () => void>();

/**
 * A thread's crumb is mounted (its header is drawn). The returned release closes the thread's
 * move picker a frame later unless a crumb for it is mounted again by then: a header remounting
 * as the thread's tab draws keeps a picker opened meanwhile, and leaving the thread (or the
 * thread moving, from here or elsewhere) closes it, so that coming back does not find it open.
 */
export function holdMovePicker(threadId: string): () => void {
  held.set(threadId, (held.get(threadId) ?? 0) + 1);
  return () => {
    const n = (held.get(threadId) ?? 1) - 1;
    if (n > 0) held.set(threadId, n);
    else held.delete(threadId);
    requestAnimationFrame(() => {
      if (held.has(threadId)) return;
      // Once: another header of the thread that went this frame finds it closed.
      const close = closers.get(threadId);
      closers.delete(threadId);
      close?.();
    });
  };
}

/** The open move picker of a thread says how it closes when its header goes (holdMovePicker); returns the unregister. */
export function closeWithHeader(threadId: string, close: () => void): () => void {
  closers.set(threadId, close);
  return () => {
    if (closers.get(threadId) === close) closers.delete(threadId);
  };
}

/**
 * Moves the thread: hands the keyboard to the thread's prompt, shows
 * "Moving to <name>…" in the crumb until the daemon answers (its pending_move takes over
 * from there), then invokes thread.move with `args` (lib/move moveArgs). A refusal is the
 * usual failure toast with the daemon's words and the thread stays where it was; the
 * prompt takes the keyboard back if it fell to the body meanwhile. The daemon's collision
 * hints are toasted as warnings, as after a new thread. With a caller's ask (`asked`) the run is
 * its answer; a refused one answers nobody (the daemon's runFromDialog). Resolves whether the call
 * succeeded.
 */
export async function moveThread(threadId: string, args: Record<string, string>, name: string, asked: AskedDialog | null = null): Promise<boolean> {
  focusMovedThreadPrompt(threadId);
  useMovePickerStore.setState((s) => ({ sending: { ...s.sending, [threadId]: name } }));
  try {
    // With a caller's ask, this run is its answer.
    const res = await runCommandForResult(MOVE_COMMAND, { ...args, ...askedArgs(asked) }, { ctx: getUiContext({ kind: "thread", id: threadId }), quiet: true });
    for (const w of res?.warnings ?? []) notify({ level: "warning", title: "Moved with a warning", description: w });
    if (res === null && focusDropped()) focusMovedThreadPrompt(threadId);
    return res !== null;
  } finally {
    useMovePickerStore.setState((s) => {
      const { [threadId]: _done, ...rest } = s.sending;
      return { sending: rest };
    });
  }
}
