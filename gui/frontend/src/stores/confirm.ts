/**
 * The app's questions: one definition and one renderer (components/confirm/ConfirmDialog.tsx) for
 * every simple question, the app's own, a command's confirmation (runCommand asks here when the
 * daemon refuses with a ConfirmationRequired detail, and invokes again with confirmed set), a page's
 * and a plugin's (dialog.show). ask(options, context) shows `options`, what is asked; `context`, who
 * asks and for what, the app fills from the real caller, and none of it comes from a caller's options.
 * requestConfirm is the short form for a yes or a no.
 *
 * One question at a time: the user's own replaces the open one, which is cancelled. A guarded one
 * (one the user did not make: a page's, a plugin's) never does: it waits its turn, oldest first, behind
 * this dialog and the app's own dialogs (registerOwnDialog). A persistent one (dialog.show's) is never
 * dropped for another dialog: the user's own request sends it back to wait, first in line, and it
 * waits behind a plugin page's own dialog too, but for a child of that dialog, which goes first.
 */
import { create } from "zustand";
import type { ConfirmTone, PluginConsentView } from "@/api/command";
import type { DialogPosition } from "@/lib/dialogPolicy";
import { DialogError, dialogSettler, type DialogCancelReason, type DialogResult, type DialogSettler } from "@/lib/dialogResult";
import type { DialogNotice } from "@/pagelib/operations";

/** A button of a question, left to right as given: the last is the main one. */
export interface QuestionButton {
  id: string;
  label: string;
  /** It does what cannot be undone: the theme's destructive colour, and, when it is not the main one, at the left apart. */
  destructive?: boolean;
}

/** What a question shows. Cancel is always there, so both ways to dismiss it may be off. */
export interface QuestionOptions {
  title: string;
  /** A muted line under the title. */
  subtitle?: string;
  /** What it is about: safe Markdown, unless the context says it is plain text. */
  text?: string;
  /** A line above the buttons in the colour of its tone. */
  notice?: DialogNotice;
  /** One to three, the last the main one. */
  buttons: readonly QuestionButton[];
  /** What Cancel says, when "Cancel" does not say what it keeps. */
  cancelLabel?: string;
  /** Near the top (upper, the default), or in the middle for a question about what lies under it. */
  position?: DialogPosition;
  /** false: a click outside does not close it. */
  dismissOnOutsideClick?: boolean;
  /** false: Escape does not close it. */
  dismissOnEscape?: boolean;
}

/** Who asks and for what, which the app fills from the real caller. The renderer draws none of it but how the text reads. */
export interface QuestionContext {
  /** The command being confirmed and its args, when a command asks (runCommand), for its own presenter. */
  command?: string;
  args?: Readonly<Record<string, string>>;
  /** A plugin's consent in parts (ConfirmationRequired.consent), for the consent dialog. */
  consent?: PluginConsentView;
  /**
   * Who asked, when not the user ("Hello", a plugin's InvokeCommand), and the names under it that its
   * asker can choose (the page and its thread). Not shown: a dialog never names who asks.
   */
  caller?: string;
  callerDetail?: string;
  /**
   * Asked by something that is not the user, which can time the question to land under a press meant
   * for something else: it waits its turn, and its buttons take no press for a moment each time the
   * dialog's content changes (DialogContent `guarded`).
   */
  guarded?: boolean;
  /** Never dropped for another dialog, and waits behind a plugin page's own dialog too (dialog.show's). */
  persistent?: boolean;
  /** A page's question while its own dialog is on top: that dialog waits for it, so it goes before what waits. */
  child?: boolean;
  /** The text is the daemon's plain text (paths, lists of files), not Markdown: paragraphs, and "- " lines as rows. */
  plainText?: boolean;
  /** What questionShown knows it by: the options, unless given. */
  key?: object;
  /** Takes it back, open or waiting: cancelled, aborted. */
  signal?: AbortSignal;
}

/** A question's answer: the button that the user pressed, or how it closed without one. */
export type AskResult = DialogResult<{ button: string }>;

/** A question's look in the short form: the daemon's tones ("neutral" for a change that loses nothing). */
export type ConfirmLookTone = ConfirmTone | "neutral";

/**
 * The short form of a question (requestConfirm), as the daemon's ConfirmationRequired gives it: a
 * title, plain text, Cancel and one button that says what happens, and who asks.
 */
export interface ConfirmRequest {
  title: string;
  message: string;
  confirmLabel: string;
  /** The way out, when "Cancel" does not say what it keeps. */
  cancelLabel?: string;
  /**
   * The command's look (ConfirmationRequired.tone), which is its button's colour: absent, it ends or
   * deletes something, in the theme's destructive colour; "success", a step forward the user takes (a
   * merge), and "neutral", a change that loses nothing (switching how threads open), in the primary
   * colour. The daemon sends only "success".
   */
  tone?: ConfirmLookTone;
  /** Centered in the window instead of near the top (questions about the content under it). */
  centered?: boolean;
  consent?: PluginConsentView;
  command?: string;
  args?: Readonly<Record<string, string>>;
  caller?: string;
  callerDetail?: string;
  guarded?: boolean;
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

/**
 * A question asked: what it shows, who asks, and its answer, which settles once. It is one object
 * from its ask to its answer, in the line and on screen, never a copy: what takes it back (withdraw,
 * questionShown) finds it where it is, also after the user's own question sent it back to wait.
 */
interface Question {
  readonly options: QuestionOptions;
  readonly context: QuestionContext;
  readonly key: object;
  readonly settler: DialogSettler<{ button: string }>;
}

interface ConfirmState {
  /** The question on screen. */
  pending: Question | null;
  /** How many times one has opened, beside it: the dialog starts over each time, for a question shown again too. */
  seq: number;
}

export const useConfirmStore = create<ConfirmState>()(() => ({ pending: null, seq: 0 }));

/** Guarded questions waiting their turn, oldest first. */
const waiting: Question[] = [];
/** The app's dialogs that are not this one, each answering whether it is open. */
const ownDialogs = new Set<() => boolean>();
/** The dialogs that only a persistent question waits behind: a plugin's own (pageDialogs.ts), whose actions' questions come over it. */
const questionsWaitFor = new Set<() => boolean>();

/** Whether a dialog is up: this one, or one of the app's own (registerOwnDialog). A plugin's pick does not take one over. */
export function appDialogOpen(): boolean {
  return useConfirmStore.getState().pending !== null || [...ownDialogs].some((open) => open());
}

function show(q: Question): void {
  useConfirmStore.setState((s) => ({ pending: q, seq: s.seq + 1 }));
}

/** Opens the oldest waiting question that may open, if nothing else is open: a child first. */
function showWaiting(): void {
  if (useConfirmStore.getState().pending !== null || [...ownDialogs].some((open) => open())) return;
  // One that has settled while it waited has nobody to hear it.
  for (let i = waiting.length - 1; i >= 0; i--) if (waiting[i]?.settler.settled) waiting.splice(i, 1);
  const held = [...questionsWaitFor].some((open) => open());
  const child = waiting.findIndex((w) => w.context.child === true);
  const i = child >= 0 ? child : waiting.findIndex((w) => !(held && w.context.persistent));
  const next = i < 0 ? undefined : waiting.splice(i, 1)[0];
  if (next) show(next);
}

useConfirmStore.subscribe(showWaiting);

/**
 * A dialog of the app's own that asks in its own store (Remove Worktree, Cleanup Worktrees,
 * plugin consent): a guarded question waits for it too. `questionsOnly`: only a persistent question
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

/**
 * Makes room for the user's own question: the open one is cancelled, or waits again if it is
 * persistent. It stays in the store until the new one replaces it, so that nothing waiting opens between.
 */
function makeRoom(): void {
  const p = useConfirmStore.getState().pending;
  if (!p) return;
  if (p.context.persistent) waiting.unshift(p);
  else p.settler.cancel("close");
}

/** Takes a question back, open or waiting: cancelled, aborted. */
function withdraw(q: Question): void {
  const i = waiting.indexOf(q);
  if (i >= 0) waiting.splice(i, 1);
  else if (useConfirmStore.getState().pending === q) useConfirmStore.setState({ pending: null });
  q.settler.cancel("aborted");
}

/**
 * Asks a question: resolved with the button that the user pressed, or cancelled with how it closed
 * (cancel, close, escape, outside; aborted when the context's signal took it back). Options that it
 * cannot show (no button, more than three) reject with a DialogError.
 */
export function ask(options: QuestionOptions, context: QuestionContext = {}): Promise<AskResult> {
  const n = options.buttons.length;
  if (n < 1 || n > 3) return Promise.reject(new DialogError("invalid", `a question has one to three buttons, and this one has ${String(n)}`));
  const q: Question = { options, context, key: context.key ?? options, settler: dialogSettler() };
  if (context.signal?.aborted) {
    q.settler.cancel("aborted");
    return q.settler.result;
  }
  context.signal?.addEventListener("abort", () => { withdraw(q); }, { once: true });
  if (context.guarded) {
    waiting.push(q);
    showWaiting();
  } else {
    makeRoom();
    show(q);
  }
  return q.settler.result;
}

/** The button of a yes in the short form. */
const CONFIRM = "confirm";

/** A short-form request as a question: its text is the daemon's plain text, its one button says what happens. */
function confirmQuestion(req: ConfirmRequest): [QuestionOptions, QuestionContext] {
  const { title, message, confirmLabel, cancelLabel, tone, centered, ...who } = req;
  // No tone ends or deletes something; "success" (a merge) and "neutral" go ahead.
  const destroys = (tone ?? "warning") === "warning";
  return [
    { title, text: message, buttons: [{ id: CONFIRM, label: confirmLabel, destructive: destroys }], ...(cancelLabel && { cancelLabel }), ...(centered && { position: "center" as const }) },
    { ...who, plainText: true, key: req },
  ];
}

/** Asks for a yes or a no (ask's short form): true when the user pressed the button that says what happens. */
export async function requestConfirm(req: ConfirmRequest, signal?: AbortSignal): Promise<boolean> {
  const [options, context] = confirmQuestion(req);
  const r = await ask(options, { ...context, ...(signal && { signal }) });
  return r.status === "resolved";
}

/** Answers the open question with the button `id`. */
export function answerButton(id: string): void {
  const p = useConfirmStore.getState().pending;
  if (!p?.options.buttons.some((b) => b.id === id)) return;
  useConfirmStore.setState({ pending: null });
  p.settler.resolve({ button: id });
}

/** Closes the open question without an answer, for `reason`. */
export function closeQuestion(reason: DialogCancelReason): void {
  const p = useConfirmStore.getState().pending;
  if (!p) return;
  useConfirmStore.setState({ pending: null });
  p.settler.cancel(reason);
}

/** Answers the open question in the short form: yes, its main button; no, its Cancel. */
export function answerConfirm(yes: boolean): void {
  const main = useConfirmStore.getState().pending?.options.buttons.at(-1);
  if (yes && main) answerButton(main.id);
  else closeQuestion("cancel");
}

/** Whether the question that `key` names (ask's context.key, else its options) is on screen, rather than waiting its turn. */
export function questionShown(key: object): boolean {
  return useConfirmStore.getState().pending?.key === key;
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
