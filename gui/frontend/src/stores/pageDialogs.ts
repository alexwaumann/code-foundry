/**
 * The dialogs that plugins' pages have open over the whole window (pagelib/dialog.tsx). The page
 * draws each one, backdrop and frame too, into a window of its own document: in the app that is a
 * view over the whole window (pageview_darwin.m's CFDialogView), in a browser a frame over the page's
 * pane (browserPageViews.ts). components/plugin/PageDialogs.tsx lays it out and blocks what is under
 * it. In the order they opened: the last is on top.
 */
import { create } from "zustand";
import { topModal } from "@/lib/modalFocus";
import { registerOwnDialog } from "./confirm";

/** Why the app asks the page to close its dialog: the page may keep it open (unsaved text). */
export type PageDialogCloseReason = "escape" | "outside";

export interface PageDialog {
  /** `${docId}:${key}` */
  id: string;
  docId: string;
  key: string;
  /** The window opened its view (dialog-opened). */
  opened: boolean;
  /** The page drew it at its size in its window: the window shows it. */
  drawn: boolean;
  /** In a browser: the window is a frame over the page's pane, and the app dims the rest. */
  inPane: boolean;
  /** To the window, about this page's document. */
  native: (packet: Record<string, unknown>) => void;
  /** To the page: the user asks to close it. */
  request: (reason: PageDialogCloseReason) => void;
}

interface PageDialogsState {
  list: readonly PageDialog[];
}

export const usePageDialogsStore = create<PageDialogsState>()(() => ({ list: [] }));

// A plugin's question (dialog.show) never comes over the user's work in one: it waits for it to close.
registerOwnDialog(usePageDialogsStore, (s) => s.list.length > 0, { questionsOnly: true });

/** The most a page may have open at once: a dialog, one opened from it, and one more (pageview_darwin.m). */
export const MAX_PAGE_DIALOGS = 3;

export function addPageDialog(dialog: PageDialog): void {
  usePageDialogsStore.setState((s) => ({ list: [...s.list.filter((d) => d.id !== dialog.id), dialog] }));
}

export function updatePageDialog(id: string, change: Partial<Pick<PageDialog, "opened" | "drawn">>): void {
  usePageDialogsStore.setState((s) => (s.list.some((d) => d.id === id) ? { list: s.list.map((d) => (d.id === id ? { ...d, ...change } : d)) } : s));
}

export function removePageDialog(id: string): void {
  usePageDialogsStore.setState((s) => (s.list.some((d) => d.id === id) ? { list: s.list.filter((d) => d.id !== id) } : s));
}

/**
 * Whether the dialog on top of the window is one of the page docId's, with nothing of the app's over
 * it: a question that the page asks now is that dialog's child, which it waits for
 * (InvokeCommandRequest.over_page_dialog). The window says so from where the call came, never the page.
 */
export function pageDialogOnTop(docId: string): boolean {
  const last = usePageDialogsStore.getState().list.at(-1);
  return last !== undefined && last.docId === docId && topModal()?.dataset.pluginDialog === last.id;
}

export function pageDialogsOf(docId: string): PageDialog[] {
  return usePageDialogsStore.getState().list.filter((d) => d.docId === docId);
}
