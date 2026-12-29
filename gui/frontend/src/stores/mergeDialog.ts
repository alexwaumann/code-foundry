/**
 * The app's merge dialog (components/pr/MergeDialog.tsx): one per window, for one pull request
 * at a time. The palette's Merge #142 opens it for the pull request in front of the user
 * (presentMerge); it runs pr.merge itself, as the question pr.merge would ask (`asked`), and
 * shows a refusal in place. Kept here, not in the dialog, so that a guarded confirm (a page's
 * question) waits for it like for the app's other dialogs (registerOwnDialog).
 *
 * A refusal stays until the next try or until the pull request changes (mergeFacts): a refresh
 * that brings the same pull request leaves it. Closed while its merge runs, the dialog lets it
 * run, and a refusal that nothing shows then is toasted. A merge belongs to its pull request, not
 * to one opening: the dialog opened again for it meanwhile shows it running, sends no second one,
 * and takes its outcome.
 */
import { create } from "zustand";
import type { MergeMethodView } from "@/api/gh";
import { mergeArgs } from "@/lib/pr/merge";
import { notify } from "@/lib/notify";
import { prRefOf, type PrRef } from "@/surfaces/pullrequestTarget";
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
  /** What runs for each pull request (pullRequestKey): a merge, or turning auto-merge on (Merge when ready). */
  running: Readonly<Record<string, "merge" | "auto">>;
  /** The last refusal, and the facts of the pull request it was about (mergeFacts). */
  refusal: { message: string; facts: string } | null;
}

export const useMergeDialogStore = create<MergeDialogState>()(() => ({ open: null, shown: false, running: {}, refusal: null }));

registerOwnDialog(useMergeDialogStore, (s) => s.shown);

let seq = 0;

/** Opens the merge dialog for pr. `head`: the commit the caller was shown, which the dialog holds it to; `method`: the caller's pick. */
export function openMergeDialog(pr: PrRef, opts: { head?: string; method?: MergeMethodView } = {}): void {
  seq += 1;
  const head = opts.head ?? pullRequestDetail(pullRequestKey(pr.slug, pr.number))?.pullRequest.headSha ?? "";
  useMergeDialogStore.setState({ open: { pr, head, method: opts.method ?? null, seq }, shown: true, refusal: null });
}

/** What runs for pr: a merge, turning auto-merge on, or nothing. */
export function mergeRunning(s: Pick<MergeDialogState, "running">, pr: PrRef): "merge" | "auto" | null {
  return s.running[pullRequestKey(pr.slug, pr.number)] ?? null;
}

/** Whether the dialog shows pr now. */
function showing(s: MergeDialogState, key: string): boolean {
  return s.shown && s.open !== null && pullRequestKey(s.open.pr.slug, s.open.pr.number) === key;
}

function setRunning(key: string, what: "merge" | "auto" | null): void {
  useMergeDialogStore.setState((s) => {
    const { [key]: _was, ...rest } = s.running;
    return { running: what === null ? rest : { ...rest, [key]: what } };
  });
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
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openMergeDialog(pr);
  return true;
}

/**
 * The dialog's confirm: pr.merge with what it shows (`head`: the commit on screen), `auto` for
 * Merge when ready. The dialog
 * asked, so the daemon does not ask again. On success it closes and the daemon's message is
 * toasted ("Merged #N (sha)", the branch's deletion under it); a refusal stays in the dialog,
 * about the pull request as it was (`facts`). A second press while one runs for that pull request
 * sends nothing, also from the dialog opened again for it.
 */
export async function confirmMerge(method: MergeMethodView, deleteBranch: boolean, auto: boolean, head: string, facts: string): Promise<void> {
  const s = useMergeDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown) return;
  const key = pullRequestKey(open.pr.slug, open.pr.number);
  if (s.running[key]) return;
  setRunning(key, auto ? "auto" : "merge");
  useMergeDialogStore.setState({ refusal: null });
  const failed: { message: string | null } = { message: null };
  const res = await runCommandForResult("pr.merge", mergeArgs(open.pr, method, deleteBranch, head, auto), {
    quiet: true,
    asked: true,
    onError: (message) => {
      failed.message = message;
    },
    expected: () => true,
  });
  setRunning(key, null);
  // The dialog that shows this pull request now, the one that ran it or opened again for it,
  // takes the outcome; another pull request's is left alone.
  const here = showing(useMergeDialogStore.getState(), key);
  if (res) {
    const message = res.message || `Merged #${String(open.pr.number)}`;
    const [title = message, ...rest] = message.split("; ");
    notify({ level: "success", title, ...(rest.length > 0 ? { description: rest.join("; ") } : {}) });
    if (here) useMergeDialogStore.setState({ shown: false, refusal: null });
    return;
  }
  if (here) {
    useMergeDialogStore.setState({ refusal: failed.message === null ? null : { message: failed.message, facts } });
    return;
  }
  if (failed.message !== null) notify({ level: "error", title: `Could not merge #${String(open.pr.number)}`, description: failed.message });
}
