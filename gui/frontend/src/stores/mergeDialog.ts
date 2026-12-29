/**
 * The app's merge dialog (components/pr/MergeDialog.tsx): one per window, for one pull request
 * at a time. The palette's Merge #142 opens it for the pull request in front of the user
 * (presentMerge); it runs pr.merge itself, as the question pr.merge would ask (`asked`), and
 * shows a refusal in place. Kept here, not in the dialog, so that a guarded confirm (a page's
 * question) waits for it like for the app's other dialogs (registerOwnDialog).
 *
 * A refusal stays until the next try or until the pull request changes (mergeFacts): a refresh
 * that brings the same pull request leaves it. Closed while its merge runs, the dialog lets it
 * run, and a refusal that nothing shows then is toasted.
 */
import { create } from "zustand";
import type { MergeMethodView } from "@/api/gh";
import { mergeArgs } from "@/lib/pr/merge";
import { notify } from "@/lib/notify";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { runCommandForResult } from "./commands";
import { registerOwnDialog } from "./confirm";
import { getUiContext } from "./context";
import { pullRequestDetail, pullRequestKey } from "./gh";

export interface MergeDialogOpen {
  pr: PrRef;
  /**
   * The head commit the caller was shown; "" for none, when the dialog's first read gives it.
   * One that is not the pull request's head now is said at once, as a push while it is open is.
   */
  head: string;
  /** The method the caller chose: picked in the dialog first. null: the repository's default (stores/mergeDefaults.ts). */
  method: MergeMethodView | null;
  /** Each opening's own: a dialog for the same pull request opened again starts afresh. */
  seq: number;
}

interface MergeDialogState {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: MergeDialogOpen | null;
  /** It shows. */
  shown: boolean;
  /** What the open dialog is running: a merge, or turning auto-merge on (Merge when ready). */
  running: "merge" | "auto" | null;
  /** The last refusal, and the facts of the pull request it was about (mergeFacts). */
  refusal: { message: string; facts: string } | null;
}

export const useMergeDialogStore = create<MergeDialogState>()(() => ({ open: null, shown: false, running: null, refusal: null }));

registerOwnDialog(useMergeDialogStore, (s) => s.shown);

let seq = 0;

/** Opens the merge dialog for pr. `head`: the commit the caller was shown, which the dialog holds it to; `method`: the caller's pick. */
export function openMergeDialog(pr: PrRef, opts: { head?: string; method?: MergeMethodView } = {}): void {
  seq += 1;
  const head = opts.head ?? pullRequestDetail(pullRequestKey(pr.slug, pr.number))?.pullRequest.headSha ?? "";
  useMergeDialogStore.setState({ open: { pr, head, method: opts.method ?? null, seq }, shown: true, running: null, refusal: null });
}

/** Closes the dialog. A merge it started runs on. */
export function closeMergeDialog(): void {
  useMergeDialogStore.setState({ shown: false, refusal: null });
}

/** The method picked in the dialog (it is the repository's default too: stores/mergeDefaults.ts). */
export function setMergeDialogMethod(method: MergeMethodView): void {
  const open = useMergeDialogStore.getState().open;
  if (open && open.method !== method) useMergeDialogStore.setState({ open: { ...open, method } });
}

/**
 * The palette's Merge #142: the merge dialog for the pull request in front of the user (the
 * focused tab's, or the thread's one open pull request: stores/context.ts), which the row
 * names. false with none, so that the palette asks for the arguments.
 */
export function presentMerge(): boolean {
  const pr = refOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openMergeDialog(pr);
  return true;
}

/** owner/name#123 as a PrRef; null for anything else. */
function refOf(v: string): PrRef | null {
  const i = v.lastIndexOf("#");
  const number = Number(v.slice(i + 1));
  const slug = v.slice(0, Math.max(i, 0));
  return i > 0 && slug.includes("/") && Number.isInteger(number) && number > 0 ? { slug, number } : null;
}

/**
 * The dialog's confirm: pr.merge with what it shows (`head`: the commit on screen), `auto` for
 * Merge when ready. The dialog
 * asked, so the daemon does not ask again. On success it closes and the daemon's message is
 * toasted ("Merged #N (sha)", the branch's deletion under it); a refusal stays in the dialog,
 * about the pull request as it was (`facts`). A second press while one runs sends nothing.
 */
export async function confirmMerge(method: MergeMethodView, deleteBranch: boolean, auto: boolean, head: string, facts: string): Promise<void> {
  const s = useMergeDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown || s.running !== null) return;
  useMergeDialogStore.setState({ running: auto ? "auto" : "merge", refusal: null });
  const failed: { message: string | null } = { message: null };
  const res = await runCommandForResult("pr.merge", mergeArgs(open.pr, method, deleteBranch, head, auto), {
    quiet: true,
    asked: true,
    onError: (message) => {
      failed.message = message;
    },
    expected: () => true,
  });
  const now = useMergeDialogStore.getState();
  // Opened again since, the dialog is another's: what it runs is its own.
  const ours = now.open?.seq === open.seq;
  const still = ours && now.shown;
  if (res) {
    const message = res.message || `Merged #${String(open.pr.number)}`;
    const [title = message, ...rest] = message.split("; ");
    notify({ level: "success", title, ...(rest.length > 0 ? { description: rest.join("; ") } : {}) });
    if (still) useMergeDialogStore.setState({ shown: false, running: null, refusal: null });
    else if (ours) useMergeDialogStore.setState({ running: null });
    return;
  }
  if (still) {
    useMergeDialogStore.setState({ running: null, refusal: failed.message === null ? null : { message: failed.message, facts } });
    return;
  }
  if (ours) useMergeDialogStore.setState({ running: null });
  if (failed.message !== null) notify({ level: "error", title: `Could not merge #${String(open.pr.number)}`, description: failed.message });
}
