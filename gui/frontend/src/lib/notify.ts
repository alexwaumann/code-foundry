/**
 * The app's one way to show a toast. Every toast has a level and a short title; anything that
 * explains (an error's reason, a path, the daemon's sentence) is the description.
 * design/toastGuard.test.ts keeps sonner's `toast` out of every other file under src
 * (components/ui/sonner.tsx re-exports it for pages).
 *
 *   notify({ level: "error", title: "Could not delete api", description: errorMessage(err) });
 *
 * In progress is a state, not a level: notifyProgress shows a neutral card with a spinner,
 * and a later notify with the same id turns it into its result in place.
 */
import { createElement, Fragment, useSyncExternalStore, type ReactNode } from "react";
import { toast } from "sonner";
import { formatChord } from "@/keys/chord";

export type NoticeLevel = "success" | "info" | "warning" | "error";

/** A toast's id: one given (to update or dismiss it later) or the one notify returns. */
export type NoticeId = string | number;

/** A button on a toast. Pressing it runs onClick, then closes the toast. */
export interface NoticeButton {
  label: string;
  onClick: () => void;
  /** The key that runs it too ("cmd+z"), drawn quieter inside the button after its label, as the app draws chords. */
  chord?: string;
  /** When the key runs it only at times: the chord is drawn only while it does. */
  chordWorks?: ChordWorks;
}

/** Whether a button's chord runs it now, and a way to hear when that changes. */
export interface ChordWorks {
  /** Read as the button draws, so that its first frame is right: from what is on screen then. */
  now: () => boolean;
  subscribe: (changed: () => void) => () => void;
}

interface NoticeContent {
  /** Short, and never variable long text (an error message, a path): that is the description. */
  title: string;
  /** What explains the title: plain text, or a node (a git op's result with its output). */
  description?: ReactNode;
  /** Replaces the toast already up with this id (in place), else names the new one. */
  id?: NoticeId;
}

export interface Notice extends NoticeContent {
  /**
   * A level tints the card; "neutral" is the plain card, for a confirmation that carries its next
   * step (the put-away Undo toast).
   */
  level: NoticeLevel | "neutral";
  /** The icon on the title line in place of the level's (a neutral card has none of its own). */
  icon?: ReactNode;
  /** Where it shows: the window's bottom-left corner; left out, the Toaster's (bottom right). */
  position?: "bottom-left";
  /** Called once it closes, however: its timer, its close button, a button, dismissNotice. Not when a notify with its id replaces it. */
  onClose?: () => void;
  /** The strong button (Open, Undo). */
  action?: NoticeButton;
  /** The quiet button before it (Show in Finder, Edit). */
  cancel?: NoticeButton;
  /**
   * Milliseconds before a toast without a button closes; the Toaster's default when left out.
   * A toast with a button stays BUTTON_TOAST_MS, whatever this says; Infinity holds either up.
   */
  duration?: number;
  /** Stays until closed, with a close button: a failure the user may need to read. */
  sticky?: boolean;
  /** A close button on a toast that still times out (a bell notification's arrival). */
  closable?: boolean;
  /**
   * A row of buttons in order, the first the strong one, in place of `action` and `cancel`: for
   * more than two (a bell notification's actions). Each runs its onClick, then closes the toast.
   */
  buttons?: NoticeButton[];
  /**
   * What sits at the title line's end in place of the close button (a bell notification's Snooze
   * and Dismiss, stores/notificationToasts.ts). It takes the place of `cancel` too.
   */
  corner?: ReactNode;
}

/**
 * How long a toast with a button (Undo, Open, Reopen, a bell notification's actions) stays: time
 * to read it and reach the button. One time for all of them, so that the user can count on it,
 * and none of it runs while the pointer or the keyboard is on the toasts (held, below).
 */
export const BUTTON_TOAST_MS = 8000;

/** A button toast's own timer: sonner's runs out while the keyboard is on the card. */
interface ButtonTimer {
  /** What is left of BUTTON_TOAST_MS. */
  left: number;
  /** When it last started running; null while held. */
  since: number | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** The button toasts that are up, each with its timer, by id. */
const buttonTimers = new Map<NoticeId, ButtonTimer>();

/** Whether the pointer is over the toasts: pointerover says where it went, pointerout with no relatedTarget that it left the window. */
let pointerOnToasts = false;
let listening = false;

const onToasts = (target: EventTarget | null) => target instanceof Element && target.closest("[data-sonner-toaster]") !== null;

/**
 * Whether the button toasts are held: the pointer or the keyboard is on the toasts (sonner
 * stacks them, and spreads them out under the pointer, so it is on all of them), or the window
 * is hidden, as sonner holds its own timers.
 */
function held(): boolean {
  return pointerOnToasts || onToasts(document.activeElement) || document.hidden;
}

function startTimer(id: NoticeId, t: ButtonTimer): void {
  t.since = Date.now();
  t.timer = setTimeout(() => {
    buttonTimers.delete(id);
    toast.dismiss(id);
  }, t.left);
}

function stopTimer(t: ButtonTimer): void {
  if (t.timer === null) return;
  clearTimeout(t.timer);
  t.timer = null;
  t.left = Math.max(0, t.left - (Date.now() - (t.since ?? Date.now())));
  t.since = null;
}

/** Holds or lets go of every button toast's timer, as held() says now. */
function holdChanged(): void {
  const hold = held();
  for (const [id, t] of buttonTimers) {
    if (hold) stopTimer(t);
    else if (t.timer === null) startTimer(id, t);
  }
}

/** The listeners that say when the pointer or the keyboard comes to the toasts or goes, once. */
function listen(): void {
  if (listening) return;
  listening = true;
  document.addEventListener("pointerover", (e) => {
    pointerOnToasts = onToasts(e.target);
    holdChanged();
  }, true);
  document.addEventListener("pointerout", (e) => {
    if (e.relatedTarget !== null) return;
    pointerOnToasts = false;
    holdChanged();
  }, true);
  document.addEventListener("focusin", holdChanged, true);
  // The keyboard's next place is known once the move is over (document.activeElement).
  document.addEventListener("focusout", () => setTimeout(holdChanged), true);
  document.addEventListener("visibilitychange", holdChanged);
}

/** A button toast that came up (again, in place): its full time, from now unless held. */
function timeButtonToast(id: NoticeId): void {
  listen();
  forgetButtonToast(id);
  const t: ButtonTimer = { left: BUTTON_TOAST_MS, since: null, timer: null };
  buttonTimers.set(id, t);
  if (!held()) startTimer(id, t);
}

function forgetButtonToast(id: NoticeId): void {
  const t = buttonTimers.get(id);
  if (t?.timer) clearTimeout(t.timer);
  buttonTimers.delete(id);
}

/** A button's label, with its chord after it, quieter (as the menus draw one). */
function buttonLabel(b: NoticeButton): ReactNode {
  if (!b.chord) return b.label;
  return createElement(Fragment, null, b.label, createElement(ButtonChord, { chord: b.chord, works: b.chordWorks }));
}

/**
 * The chord after a button's label, drawn while `works` says that it runs the button, if it is
 * given. One that does not keeps its room, so that nothing on the card moves as it comes and goes.
 */
function ButtonChord({ chord, works }: { chord: string; works: ChordWorks | undefined }): ReactNode {
  const shown = useSyncExternalStore(works?.subscribe ?? noSubscription, works?.now ?? always);
  return createElement("span", { className: shown ? "ml-1.5 font-normal opacity-70" : "invisible ml-1.5 font-normal", "aria-hidden": shown ? undefined : true, "data-chord": shown ? "" : "off" }, formatChord(chord));
}

const noSubscription = () => () => {};
const always = () => true;

/** The card's button look (components/ui/sonner.tsx's action and cancel), for a `buttons` row. */
const BUTTON = "inline-flex h-6 items-center rounded-sm px-2 text-body-sm font-medium whitespace-nowrap outline-none focus-visible:ring-2 focus-visible:ring-cf-focus/50";
const STRONG = `${BUTTON} bg-cf-text text-cf-surface-overlay hover:opacity-90`;
const QUIET = `${BUTTON} bg-cf-text/10 text-cf-text hover:bg-cf-text/15`;

let buttonRows = 0;

/** A `buttons` row: sonner draws an element given as the action as it is, on the card's button row. */
function buttonRow(buttons: NoticeButton[], id: NoticeId): ReactNode {
  return createElement(
    "div",
    { className: "row-start-2 col-start-2 col-end-5 mt-2 flex flex-wrap gap-1.5", "data-notice-buttons": "" },
    buttons.map((b, i) =>
      createElement(
        "button",
        {
          key: `${String(i)}:${b.label}`,
          type: "button",
          className: i === 0 ? STRONG : QUIET,
          "data-button": "",
          onClick: () => {
            b.onClick();
            toast.dismiss(id);
          },
        },
        buttonLabel(b),
      ),
    ),
  );
}

let notices = 0;

/** Shows a toast; returns its id. Showing one again with the same id replaces it in place. */
export function notify(n: Notice): NoticeId {
  let id = n.id;
  const asButton = (b: NoticeButton | undefined) => (b ? { label: buttonLabel(b), onClick: b.onClick } : undefined);
  let action: ReactNode | ReturnType<typeof asButton> = asButton(n.action);
  let cancel = asButton(n.cancel);
  if (n.buttons && n.buttons.length > 0) {
    // The row's buttons close their own toast, so it needs its id before sonner makes one.
    const rowId = n.id ?? `notice-row-${String(++buttonRows)}`;
    id = rowId;
    action = buttonRow(n.buttons, rowId);
    cancel = undefined;
  }
  // Sonner draws an element given as the cancel as it is; the card's grid puts it in the close button's cell.
  const corner = n.corner ? createElement("div", { className: "col-start-5 row-start-1 -mr-1 flex items-center", "data-notice-corner": "" }, n.corner) : undefined;
  // A toast with a button keeps its time while the pointer or the keyboard is on it, which
  // sonner's timer does not for the keyboard: it runs on a timer of its own (timeButtonToast).
  const hasButton = !!(n.action || n.cancel || corner || (n.buttons && n.buttons.length > 0));
  const stays = n.sticky || n.duration === Infinity;
  const ownTimer = hasButton && !stays;
  if (ownTimer) id ??= `notice-${String(++notices)}`;
  const closed = (): void => {
    if (id !== undefined) forgetButtonToast(id);
    n.onClose?.();
  };
  // Every option is passed, set or not: sonner merges an update into the toast it replaces,
  // so a result that replaces a progress toast must clear what it does not set.
  const show = n.level === "neutral" ? toast : toast[n.level];
  const shown = show(n.title, {
    id,
    description: n.description,
    action,
    cancel: corner ?? cancel,
    icon: n.icon,
    position: n.position,
    onDismiss: closed,
    onAutoClose: closed,
    duration: stays || ownTimer ? Infinity : n.duration,
    closeButton: !corner && ((n.sticky ?? false) || (n.closable ?? false)),
  });
  if (ownTimer) timeButtonToast(shown);
  else forgetButtonToast(shown);
  return shown;
}

/** A neutral toast with a spinner, up until a notify with its id replaces it or it is dismissed. */
export function notifyProgress(p: NoticeContent): NoticeId {
  // A button toast that it replaces takes its timer along.
  if (p.id !== undefined) forgetButtonToast(p.id);
  return toast.loading(p.title, { id: p.id, description: p.description });
}

/** Takes a toast down; with no id, every toast. */
export function dismissNotice(id?: NoticeId): void {
  if (id === undefined) for (const key of [...buttonTimers.keys()]) forgetButtonToast(key);
  else forgetButtonToast(id);
  toast.dismiss(id);
}
