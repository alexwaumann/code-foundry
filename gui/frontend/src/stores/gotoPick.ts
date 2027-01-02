/**
 * A pick in the palette's go-to pages (Go to Thread, Go to Pull Request, Go to File): Enter or a
 * click picks the row for whoever asked, and opens nothing. The window starts one for itself, such
 * as the palette's Merge with its own sections (pickPullRequest) or the thread that a pull request
 * is linked to (pickThread), and for a caller's pick
 * (thread.goto, pr.goto and file.goto with pick; internal/command's pickers), and a plugin's pick
 * of its own rows (picker.show, components/palette/PluginPicker.tsx), which hears the row's name in
 * dialog.answered. A pick leaves no trace in the user's own use of the page: no
 * recent file, no history, no query kept for the next open.
 */
import { create } from "zustand";
import type { KnownPr } from "@/lib/knownPrs";
import { parsePickerItems, type PickerRow } from "@/lib/pickerItems";
import type { DialogCancelReason } from "@/lib/dialogResult";
import { answerAsked, onAskedClose, type AskedDialog } from "./askedDialog";
import { appDialogOpen } from "./confirm";
import { canFindIn } from "./fileFinder";
import { useUiStore } from "./ui";

export type PickKind = "thread" | "pull request" | "file" | "item";

/** How the user closed the palette on a pick, as a plugin's pick (picker.show) answers it. */
export type PickCloseReason = Extract<DialogCancelReason, "escape" | "outside" | "close">;

/** Go to Pull Request's sections in a pick: their titles in order, and the one a pull request is in ("" for none). */
export interface PullRequestSections {
  titles: readonly string[];
  of: (k: KnownPr) => string;
}

export interface GotoPick {
  kind: PickKind;
  /** Who picks, as the page's chip names them ("Pick a thread for …"); "" for the user's own pick. */
  caller: string;
  /** The row picked: a thread's id, a pull request as owner/name#number, a file's absolute path. */
  pick: (value: string) => void;
  /** The palette closed with no pick: by Escape, a press outside it, or anything else (close). */
  cancel: (how: PickCloseReason) => void;
  /** What the chip says the pick is for ("Merge a pull request"), in place of "Pick a …". */
  purpose?: string;
  /** Go to Pull Request only: its sections, and why a pull request is dimmed ("" when it is not), for the viewer (their login, "" unknown). */
  sections?: PullRequestSections;
  reason?: (k: KnownPr, viewer: string) => string;
  /** Go to Pull Request only: no merged or closed pull request (lib/pr/palettePick stillOpen). */
  openOnly?: boolean;
  /** Go to Thread only: why a thread is dimmed ("Linked"), "" when it is not. A dimmed row is still picked. */
  threadReason?: (id: string) => string;
  /** Go to Thread only: why a thread cannot be picked, by its id; it is dimmed with that, and Enter passes it by. */
  refused?: Readonly<Record<string, string>>;
  /** A plugin's pick only: its rows, and what its empty search field says. */
  items?: readonly PickerRow[];
  placeholder?: string;
}

export const useGotoPickStore = create<{ pick: GotoPick | null }>()(() => ({ pick: null }));

/** The pick that the open go-to page makes, null for an ordinary one: for what code outside React reads. */
export const gotoPick = (): GotoPick | null => useGotoPickStore.getState().pick;

/** The pick taken off the page, so that it ends once. */
function take(): GotoPick | null {
  const p = useGotoPickStore.getState().pick;
  if (p) useGotoPickStore.setState({ pick: null });
  return p;
}

/** How the palette is being closed, when the user closed it by Escape or a press outside it (notePaletteClose). */
let closing: PickCloseReason | null = null;

/** The palette closes for `reason` (its dialog's): what a pick waiting there is cancelled with. */
export function notePaletteClose(reason: DialogCancelReason | undefined): void {
  closing = reason === "escape" || reason === "outside" ? reason : "close";
}

// The palette that closes, or turns to another page, without a pick ends the pick as cancelled.
useUiStore.subscribe((s, prev) => {
  if (!prev.palette.open || (s.palette.open && s.palette.page === prev.palette.page)) return;
  const how = (!s.palette.open && closing) || "close";
  closing = null;
  take()?.cancel(how);
});

/** Opens a go-to page on `p`: `open` opens the page. A pick still waiting is cancelled first. */
function startPick(p: GotoPick, open: () => void): void {
  take()?.cancel("close");
  open();
  useGotoPickStore.setState({ pick: p });
}

/**
 * Enter or a click on a row of a picking page: the row goes to the pick, and the palette closes,
 * unless the pick turned it to another page (a command's next prompt, palette/subjectPicks).
 */
export function pickRow(value: string): void {
  const p = take();
  if (!p) return;
  const page = useUiStore.getState().palette.page;
  p.pick(value);
  const now = useUiStore.getState().palette;
  if (now.open && now.page === page) useUiStore.getState().closePalette(true);
}

/** What the window's own pick of a pull request gives Go to Pull Request (GotoPick's), and what it does with the pick. */
export interface PullRequestPick extends Pick<GotoPick, "purpose" | "sections" | "reason" | "openOnly"> {
  caller?: string;
  onPick: (pr: { slug: string; number: number }) => void;
  onCancel?: () => void;
}

/**
 * The window's own pick of a pull request in Go to Pull Request, with sections and reasons, such
 * as the palette's Merge: `onPick` gets the one picked, which the window then acts on itself.
 */
export function pickPullRequest(o: PullRequestPick): void {
  startPick(
    {
      kind: "pull request",
      caller: o.caller ?? "",
      pick: (value) => {
        const at = value.lastIndexOf("#");
        o.onPick({ slug: value.slice(0, at), number: Number(value.slice(at + 1)) });
      },
      cancel: () => o.onCancel?.(),
      ...(o.purpose && { purpose: o.purpose }),
      ...(o.sections && { sections: o.sections }),
      ...(o.reason && { reason: o.reason }),
      ...(o.openOnly && { openOnly: true }),
    },
    () => {
      useUiStore.getState().openPullRequestsPalette();
    },
  );
}

/** What the window's own pick of a thread gives Go to Thread (GotoPick's), and what it does with the pick. */
export interface ThreadPick extends Pick<GotoPick, "purpose" | "threadReason"> {
  onPick: (id: string) => void;
  onCancel?: () => void;
}

/**
 * The window's own pick of a thread in Go to Thread, which ranks every thread as it always does
 * (the space on screen's first): `onPick` gets the one picked, which the window then acts on. It
 * gives the pick, for setPickRefused.
 */
export function pickThread(o: ThreadPick): GotoPick {
  const p: GotoPick = {
    kind: "thread",
    caller: "",
    pick: o.onPick,
    cancel: () => o.onCancel?.(),
    ...(o.purpose && { purpose: o.purpose }),
    ...(o.threadReason && { threadReason: o.threadReason }),
  };
  startPick(p, () => {
    useUiStore.getState().openThreadsPalette("");
  });
  return p;
}

/** Why the threads of pick `p` cannot be picked, by id, while it is still the one open. */
export function setPickRefused(p: GotoPick, refused: Readonly<Record<string, string>>): void {
  useGotoPickStore.setState((s) => (samePick(s.pick, p) && s.pick ? { pick: { ...s.pick, refused } } : s));
}

/** What the window's own pick of its rows gives the palette's pick page (GotoPick's), and what it does with the pick. */
export interface RowsPick {
  purpose: string;
  placeholder: string;
  rows: readonly PickerRow[];
  onPick: (id: string) => void;
}

/**
 * The window's own pick of rows it has (palette/subjectPicks: the project that Rename Project… acts
 * on), on the page of a plugin's pick: `onPick` gets the id of the one picked. It gives the pick,
 * for setPickRows.
 */
export function pickRows(o: RowsPick): GotoPick {
  const p: GotoPick = { kind: "item", caller: "", pick: o.onPick, cancel: () => {}, items: o.rows, purpose: o.purpose, placeholder: o.placeholder };
  startPick(p, () => {
    useUiStore.getState().openPickerPalette();
  });
  return p;
}

/** The rows of pick `p` again, such as with why some cannot be picked, while it is still the one open. */
export function setPickRows(p: GotoPick, rows: readonly PickerRow[]): void {
  useGotoPickStore.setState((s) => (samePick(s.pick, p) && s.pick ? { pick: { ...s.pick, items: rows } } : s));
}

/** Whether the open pick is `p`, or `p` with rows or reasons set since: its answer is the same one. */
function samePick(open: GotoPick | null, p: GotoPick): boolean {
  return open !== null && open.pick === p.pick;
}

/** Whether the user has the palette open, for anything: a caller's pick does not take it over. */
export const paletteOpen = (): boolean => useUiStore.getState().palette.open;

/** Whether the palette or a dialog is up: a plugin's pick (picker.show) takes over neither. */
export const pickerBusy = (): boolean => paletteOpen() || appDialogOpen();

/**
 * A caller's pick (thread.goto, pr.goto or file.goto with pick, or a plugin's picker.show): the
 * page in pick mode, whose row answers the caller and whose close declines. The caller that goes
 * closes it. Gives why the window cannot show it, else null.
 */
export function pickForCaller(kind: PickKind, params: Readonly<Record<string, string>>, asked: AskedDialog | null): string | null {
  if (!asked) return "a pick is for a caller that waits for it";
  let open: () => void;
  let rows: PickerRow[] | null = null;
  switch (kind) {
    case "item":
      rows = parsePickerItems(params.items);
      if (!rows) return "the pick's rows are not a list of rows with an id and a name";
      open = () => {
        useUiStore.getState().openPickerPalette();
      };
      break;
    case "thread":
      open = () => {
        useUiStore.getState().openThreadsPalette(params.query ?? "");
      };
      break;
    case "pull request":
      open = () => {
        useUiStore.getState().openPullRequestsPalette();
      };
      break;
    case "file": {
      const thread = params.thread ?? "";
      if (!canFindIn(thread)) return "this window has no checkout of that thread to pick a file from";
      open = () => {
        useUiStore.getState().openFilesPalette(thread, "files", params.query ?? "");
      };
      break;
    }
  }
  const p: GotoPick = {
    kind,
    caller: params.caller ?? "",
    pick: (value) => {
      stop();
      answerAsked(asked, "done", value);
    },
    cancel: (how) => {
      stop();
      // A plugin's pick answers with how the user closed it; the others' callers hear a no.
      answerAsked(asked, "declined", kind === "item" ? how : undefined);
    },
    ...(rows && { items: rows, purpose: params.title ?? "", placeholder: params.placeholder ?? "" }),
  };
  const stop = onAskedClose(asked, () => {
    // The caller went: the page closes, and nobody is told of a cancel.
    if (useGotoPickStore.getState().pick !== p) return;
    useGotoPickStore.setState({ pick: null });
    useUiStore.getState().closePalette(true);
  });
  startPick(p, open);
  return null;
}
