/**
 * Where a daemon notification's button leads (UiIntent.Notify.link): "<kind>:<target>". A
 * registry, not a switch: a new kind is one entry. A link this window does not know gets no
 * button.
 */
import { runCommandForResult } from "./commands";
import { openThread } from "./openThread";
import { undoFromLink } from "./themeCards";
import { editTheme } from "./themePicker";
import { openSettingsPage, useViewsStore } from "./views";

const kinds: Readonly<Record<string, (target: string) => void>> = {
  // "answer:<toast>": the button of a page's toast (notification.post with action), whose post
  // waits to hear that it was pressed.
  answer: (toast) => {
    pressed.add(toast);
    answerToast(toast, "pressed");
  },
  // "thread:<id>": that thread (a toast about a thread a page started or handed a task).
  thread: (id) => {
    openThread(id);
  },
  // "settings:memory": that Settings page.
  settings: (page) => {
    openSettingsPage(page);
  },
  // "theme-edit:<id>": the Themes page's editor on that theme (a thread applied it).
  "theme-edit": (id) => {
    void editTheme(id);
  },
  // "theme-undo:<scheme>:<id>:<previous>[:<version>]": a theme card's Undo, by the card's
  // rule (stores/themeCards.ts), while the slot still shows the theme.
  "theme-undo": (target) => {
    undoFromLink(target);
  },
};

/** The toasts whose button this window pressed: their close that follows answers nothing more. */
const pressed = new Set<string>();

function answerToast(toast: string, answer: "pressed" | "closed"): void {
  // A post that stopped waiting (another window's press, its caller gone) is no error.
  void runCommandForResult("notification.toast.answer", { toast, answer }, { quiet: true, expected: () => true });
}

/**
 * A toast whose caller waits on its button ("answer:<toast>"): the id it is shown with, which
 * notification.toast.close takes down, and its close without a press, which the caller hears.
 */
export function answeredToast(link: string): { id: string; onClose: () => void } | null {
  if (!link.startsWith("answer:")) return null;
  const id = link.slice("answer:".length);
  if (!id) return null;
  return {
    id,
    onClose: () => {
      if (!pressed.delete(id)) answerToast(id, "closed");
    },
  };
}

/**
 * Whether this window shows a page (UiIntent.Notify.unless_showing): a toast about a change
 * that page already shows is skipped there. A registry; a page it does not know never is.
 */
const pages: Readonly<Record<string, () => boolean>> = {
  themes: () => useViewsStore.getState().themesOpen,
};

export function showingPage(page: string): boolean {
  return pages[page]?.() ?? false;
}

/** What clicking the link does; null for a link this window does not know (or an empty target). */
export function notifyLinkAction(link: string): (() => void) | null {
  const at = link.indexOf(":");
  if (at <= 0) return null;
  const open = kinds[link.slice(0, at)];
  const target = link.slice(at + 1);
  if (!open || !target) return null;
  return () => {
    open(target);
  };
}
