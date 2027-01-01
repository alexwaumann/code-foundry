/**
 * Confirmation prompts for destructive commands. The daemon refuses such a command with
 * a ConfirmationRequired detail; runCommand asks here and re-invokes with confirmed set.
 * One prompt at a time: a second request while one is open cancels the first. A guarded
 * request (one the user did not make: a page's, a plugin's question) never does: it waits its
 * turn, behind this dialog and the app's own dialogs (registerOwnDialog). The user's own request
 * cancels a page's, which the page then hears as a no; a plugin's question waits again, first in
 * line, since it is never dropped for another dialog.
 */
import { create } from "zustand";
import type { ConfirmTone, PluginConsentView } from "@/api/command";
import type { DialogCancelReason, DialogNotice } from "@/pagelib/operations";

/** A question's look: the daemon's tones ("neutral" for a change that loses nothing). */
export type ConfirmLookTone = ConfirmTone | "neutral";

export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  /** The way out, when "Cancel" does not say what it keeps. */
  cancelLabel?: string;
  /**
   * A third answer (requestChoice), the one that destroys (Discard): a text button in the error
   * colour at the left. The confirm button then is the answer that keeps (Save), in the primary colour.
   */
  alternateLabel?: string;
  /**
   * The command's look (ConfirmationRequired.tone), which is its main button's colour: absent, it
   * ends or deletes something, in the theme's destructive colour; "success", a step forward the user
   * takes (a merge), and "neutral", a change that loses nothing (switching how threads open), in the
   * primary colour. The daemon sends only "success".
   */
  tone?: ConfirmLookTone;
  /** Centered in the window instead of near the top (questions about the content under it). */
  centered?: boolean;
  /** A plugin's consent in parts (ConfirmationRequired.consent), for the consent dialog. */
  consent?: PluginConsentView;
  /** The command being confirmed and its args, when a command asks (runCommand). */
  command?: string;
  args?: Readonly<Record<string, string>>;
  /**
   * Who asked to run it, when not the user ("Hello", a plugin's InvokeCommand). ConfirmDialog does
   * not show it: a dialog never names who asks, its title says what is acted on.
   */
  caller?: string;
  /** Names under `caller` that its asker can choose (the page and its thread); not shown either. */
  callerDetail?: string;
  /**
   * Asked by something that is not the user, which can time the question to land under a
   * press meant for something else: it queues, and Confirm takes no press for a moment each
   * time the dialog's content changes (DialogContent `guarded`).
   */
  guarded?: boolean;
  /**
   * A plugin's question (dialog.show, requestQuestion): its buttons after Cancel, left to right, the
   * last the main one, in place of the confirm button. The answer is the id of the one pressed.
   */
  buttons?: readonly QuestionButton[];
  /** The message is Markdown, drawn without images, whose links open only on a click. */
  markdown?: boolean;
  /** A muted line under the title (a plugin's question). */
  subtitle?: string;
  /** A line above the buttons in the colour of its tone (a plugin's question). */
  notice?: DialogNotice;
  /** false: Escape does not close it; Cancel still does. */
  dismissOnEscape?: boolean;
  /** false: a click outside does not close it; Cancel still does. */
  dismissOnOutsideClick?: boolean;
  /**
   * A page's question while its own dialog is on top (requestQuestion): that dialog waits for it, so it
   * does not wait for that dialog, and goes before what waits.
   */
  child?: boolean;
}

/** How the user closed a question without a button: what dialog.answered says with declined. */
export type QuestionCloseReason = Extract<DialogCancelReason, "cancel" | "close" | "escape" | "outside">;

/** A plugin's question's answer: the button that the user pressed, or how they closed it. */
export type QuestionReply = { button: string } | { reason: QuestionCloseReason };

/** A button of a plugin's question (pageapi.DialogButton). */
export interface QuestionButton {
  id: string;
  label: string;
  destructive?: boolean;
}

/** Asks for a confirmation and resolves the user's yes or no: the generic dialog, a page's question, a second stage. */
export type ConfirmPresenter = (req: ConfirmRequest) => Promise<boolean>;

/**
 * The user's answer in a command's own dialog: yes or no, or a yes that narrows what was asked, whose
 * args go into the confirmed invoke (the worktrees the user left ticked in Clean up, of those listed).
 * Only a command's own presenter answers this way, at its first question: a page asks with its own
 * presenter (invokeConfirmed `ask`), which answers yes or no, and the CLI's --yes carries no args. The
 * daemon checks the args of the confirmed call as it checks any call's (worktree.cleanup refuses a
 * worktree that would not go).
 */
export type ConfirmAnswer = boolean | { args: Readonly<Record<string, string>> };

/** A command's own dialog for its confirmation (registerConfirmPresenter). */
export type OwnConfirmPresenter = (req: ConfirmRequest) => Promise<ConfirmAnswer>;

const presenters = new Map<string, OwnConfirmPresenter>();

/**
 * Lets a command confirm in its own dialog instead of the generic one (the plugin
 * consent dialog for plugin.enable and plugin.install). Returns the unregister function.
 */
export function registerConfirmPresenter(command: string, p: OwnConfirmPresenter): () => void {
  presenters.set(command, p);
  return () => {
    if (presenters.get(command) === p) presenters.delete(command);
  };
}

/** A command's own confirm presenter, if one is registered. */
export function confirmPresenter(command: string): OwnConfirmPresenter | undefined {
  return presenters.get(command);
}

const secondStage = new Map<string, ConfirmPresenter>();

/**
 * Lets a command answer its second-stage confirmation (one with args, e.g. removing a
 * worktree turned out to delete uncommitted work) in its own dialog: the remove-worktree
 * dialog already named the files that go, so a yes there answers this one too. The
 * request carries the original args. Returns the unregister function.
 */
export function registerSecondStagePresenter(command: string, p: ConfirmPresenter): () => void {
  secondStage.set(command, p);
  return () => {
    if (secondStage.get(command) === p) secondStage.delete(command);
  };
}

/** A command's own second-stage presenter, if one is registered. */
export function secondStagePresenter(command: string): ConfirmPresenter | undefined {
  return secondStage.get(command);
}

/** Takes the answer of a request: yes or no, and for a no how the user closed the dialog ("close" when the app did). */
type Resolve = (yes: boolean, how?: QuestionCloseReason) => void;

interface ConfirmState {
  pending: (ConfirmRequest & { resolve: Resolve; alternate?: () => void; press?: (id: string) => void; seq?: number; asked?: ConfirmRequest }) | null;
}

export const useConfirmStore = create<ConfirmState>()(() => ({ pending: null }));

/** Each opened prompt's number: the dialog starts over on a new one. */
let seq = 0;
/** Guarded requests waiting their turn, oldest first. */
const waiting: { req: ConfirmRequest; resolve: Resolve; press?: (id: string) => void }[] = [];
/** The app's dialogs that are not this one, each answering whether it is open. */
const ownDialogs = new Set<() => boolean>();
/** The dialogs that only a plugin's question waits behind: a plugin's own (pageDialogs.ts), whose actions' questions come over it. */
const questionsWaitFor = new Set<() => boolean>();

/** Whether a dialog is up: this one, or one of the app's own (registerOwnDialog). A plugin's pick does not take one over. */
export function appDialogOpen(): boolean {
  return useConfirmStore.getState().pending !== null || [...ownDialogs].some((open) => open());
}

/**
 * Opens the oldest guarded request that may open, if nothing else is open: a plugin's question waits
 * behind a plugin's dialog too, but for a child of that dialog, which goes first.
 */
function showWaiting(): void {
  if (useConfirmStore.getState().pending !== null || [...ownDialogs].some((open) => open())) return;
  const held = [...questionsWaitFor].some((open) => open());
  const child = waiting.findIndex((w) => w.req.child === true);
  const i = child >= 0 ? child : waiting.findIndex((w) => !(held && w.press));
  const next = i < 0 ? undefined : waiting.splice(i, 1)[0];
  if (next) useConfirmStore.setState({ pending: { ...next.req, resolve: next.resolve, ...(next.press && { press: next.press }), seq: ++seq, asked: next.req } });
}

useConfirmStore.subscribe(showWaiting);

/**
 * A dialog of the app's own that asks in its own store (Remove Worktree, Cleanup Worktrees,
 * plugin consent): a guarded request waits for it too. `questionsOnly`: only a plugin's question
 * waits for it, a plugin's own dialog, which the questions of its actions come over. Returns the
 * unregister function.
 */
export function registerOwnDialog<S>(store: { getState: () => S; subscribe: (fn: () => void) => () => void }, open: (s: S) => boolean, opts: { questionsOnly?: boolean } = {}): () => void {
  const isOpen = () => open(store.getState());
  const set = opts.questionsOnly ? questionsWaitFor : ownDialogs;
  set.add(isOpen);
  const stop = store.subscribe(showWaiting);
  return () => {
    stop();
    set.delete(isOpen);
  };
}

/** Makes room for the user's own request: the open one is cancelled, or waits again if it is a plugin's question. */
function makeRoom(): void {
  const p = useConfirmStore.getState().pending;
  if (p?.asked && p.press) waiting.unshift({ req: p.asked, resolve: p.resolve, press: p.press });
  else p?.resolve(false);
}

/** Opens the confirm dialog; resolves true on confirm, false on cancel or dismissal. */
export function requestConfirm(req: ConfirmRequest): Promise<boolean> {
  if (req.guarded) {
    return new Promise((resolve) => {
      waiting.push({ req, resolve });
      showWaiting();
    });
  }
  makeRoom();
  return new Promise((resolve) => {
    useConfirmStore.setState({ pending: { ...req, resolve, seq: ++seq } });
  });
}

/**
 * Asks a plugin's question (dialog.show), which waits its turn as any guarded request does: resolves
 * the button the user pressed, or how they closed it ("close" when it was taken back: withdrawConfirm).
 */
export function requestQuestion(req: ConfirmRequest & { buttons: readonly QuestionButton[]; guarded: true }): Promise<QuestionReply> {
  return new Promise((resolve) => {
    waiting.push({ req, resolve: (_, how = "close") => { resolve({ reason: how }); }, press: (button) => { resolve({ button }); } });
    showWaiting();
  });
}

/** Answers the open question with the button `id`. */
export function answerButton(id: string): void {
  const p = useConfirmStore.getState().pending;
  if (!p?.press) return;
  useConfirmStore.setState({ pending: null });
  p.press(id);
}

/** Takes back a guarded request, open or waiting, as a no; anything else's dialog stays. */
export function withdrawConfirm(req: ConfirmRequest): void {
  const i = waiting.findIndex((w) => w.req === req);
  if (i >= 0) {
    waiting.splice(i, 1)[0]?.resolve(false);
    return;
  }
  if (useConfirmStore.getState().pending?.asked === req) answerConfirm(false);
}

/** Whether the dialog shows the guarded request now, rather than keeping it waiting its turn. */
export function confirmShown(req: ConfirmRequest): boolean {
  return useConfirmStore.getState().pending?.asked === req;
}

/** How a three-way prompt was answered: its confirm button, its alternate one, or dismissed. */
export type ConfirmChoice = "confirm" | "alternate" | "cancel";

/** Opens the confirm dialog with `alternateLabel`'s third button. */
export function requestChoice(req: ConfirmRequest & { alternateLabel: string }): Promise<ConfirmChoice> {
  makeRoom();
  return new Promise((resolve) => {
    useConfirmStore.setState({
      pending: {
        ...req,
        seq: ++seq,
        resolve: (yes) => {
          resolve(yes ? "confirm" : "cancel");
        },
        alternate: () => {
          resolve("alternate");
        },
      },
    });
  });
}

/** Answers the open prompt with its alternate button. */
export function answerAlternate(): void {
  const p = useConfirmStore.getState().pending;
  if (!p?.alternate) return;
  useConfirmStore.setState({ pending: null });
  p.alternate();
}

/** Answers the open prompt; a no says how the user closed it, for a plugin's question. */
export function answerConfirm(yes: boolean, how?: QuestionCloseReason): void {
  const p = useConfirmStore.getState().pending;
  if (!p) return;
  useConfirmStore.setState({ pending: null });
  p.resolve(yes, how);
}

/**
 * A question's text in blocks: its paragraphs (an empty line between them), and the lines that start
 * with "- " together as a list, drawn as rows (what a restart cuts off). The CLI prints them as they are.
 */
export function textBlocks(text: string): (string | string[])[] {
  const blocks: (string | string[])[] = [];
  for (const para of text.split(/\n\s*\n/)) {
    let lines: string[] = [];
    let rows: string[] = [];
    const flush = () => {
      if (lines.length > 0) blocks.push(lines.join("\n"));
      if (rows.length > 0) blocks.push(rows);
      lines = [];
      rows = [];
    };
    for (const line of para.split("\n")) {
      if (line.startsWith("- ")) {
        if (lines.length > 0) {
          blocks.push(lines.join("\n"));
          lines = [];
        }
        rows.push(line.slice(2));
      } else {
        if (rows.length > 0) {
          blocks.push(rows);
          rows = [];
        }
        lines.push(line);
      }
    }
    flush();
  }
  return blocks.filter((b) => b.length > 0);
}
