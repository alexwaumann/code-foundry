/**
 * The app's merge dialog (components/pr/MergeDialog.tsx): one per window, for one pull request
 * at a time. The palette's Merge #142 opens it for the pull request in front of the user
 * (presentMerge), and a caller's pr.merge with ask for the one it names (stores/views.ts); it
 * runs pr.merge itself, as the question pr.merge would ask (`asked`), and shows a refusal in
 * place. The run that a caller's ask waits for carries its dialog and window (askedArgs), so that
 * the daemon answers the caller with its result. Closed, the dialog answers that caller: with
 * the refusal it showed (refused), else declined; closed while its merge runs, the merge's end
 * answers it. Kept here, not in the dialog, so that a guarded confirm (a page's
 * question) waits for it like for the app's other dialogs (registerOwnDialog).
 *
 * A refusal stays until the next try or until the pull request changes (mergeFacts): a refresh
 * that brings the same pull request leaves it. Closed while its merge runs, the dialog lets it
 * run, and a refusal that nothing shows then is toasted. A merge belongs to its pull request, not
 * to one opening: the dialog opened again for it meanwhile shows it running, sends no second one,
 * and takes its outcome; a later caller's ask there hears that an earlier try merged it
 * (unavailable), since the user closed nothing.
 */
import { create } from "zustand";
import type { MergeMethodView } from "@/api/gh";
import { mergeArgs } from "@/lib/pr/merge";
import { notify } from "@/lib/notify";
import { answerAsked, askedArgs, couldNotShow, onAskedClose, openAsked, type AskedDialog } from "./askedDialog";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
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
  /** Whether the Branch box starts checked: the caller's say, else yes. */
  deleteBranch: boolean;
  /** Each opening's own: a dialog for the same pull request opened again starts afresh. */
  seq: number;
  /** The caller's ask that waits for this opening; null for none, and once it is answered. */
  asked: AskedDialog | null;
}

interface MergeDialogState {
  /** The last opening; kept while it closes, so that it is drawn until it is gone. */
  open: MergeDialogOpen | null;
  /** It shows. */
  shown: boolean;
  /**
   * What runs for each pull request (pullRequestKey): a merge, or turning auto-merge on (Merge
   * when ready), and the opening that started it.
   */
  running: Readonly<Record<string, { what: "merge" | "auto"; seq: number }>>;
  /** The last refusal, and the facts of the pull request it was about (mergeFacts). */
  refusal: { message: string; facts: string } | null;
}

export const useMergeDialogStore = create<MergeDialogState>()(() => ({ open: null, shown: false, running: {}, refusal: null }));

registerOwnDialog(useMergeDialogStore, (s) => s.shown);

let seq = 0;

/** What a caller of the merge dialog gives it (all but `pr` optional). */
export interface MergeAsk {
  /** The commit the caller was shown, which the dialog holds the merge to; else the one it reads first. */
  head?: string;
  /** The caller's method, picked in the dialog first. */
  method?: MergeMethodView;
  /** Whether the Branch box starts checked; else yes. */
  deleteBranch?: boolean;
  /** The caller's ask that waits for the dialog. */
  asked?: AskedDialog | null;
}

/** Opens the merge dialog for pr, with what the caller gives (MergeAsk). An opening that it replaces answers its caller. */
export function openMergeDialog(pr: PrRef, opts: MergeAsk = {}): void {
  settleAsk(null);
  seq += 1;
  const head = opts.head ?? pullRequestDetail(pullRequestKey(pr.slug, pr.number))?.pullRequest.headSha ?? "";
  const asked = opts.asked ?? null;
  useMergeDialogStore.setState({ open: { pr, head, method: opts.method ?? null, deleteBranch: opts.deleteBranch ?? true, seq, asked }, shown: true, refusal: null });
  // The caller went before the user answered: the dialog closes, and nobody hears it.
  onAskedClose(asked, () => {
    const s = useMergeDialogStore.getState();
    if (s.open?.asked === asked) useMergeDialogStore.setState({ open: { ...s.open, asked: null }, shown: false, refusal: null });
  });
}

/** What runs for pr: a merge, turning auto-merge on, or nothing. */
export function mergeRunning(s: Pick<MergeDialogState, "running">, pr: PrRef): "merge" | "auto" | null {
  return s.running[pullRequestKey(pr.slug, pr.number)]?.what ?? null;
}

/**
 * Answers the ask of the opening there, which the user leaves: with the refusal that it showed
 * (refused), else declined. One whose merge runs is answered by that merge's end (confirmMerge).
 */
function settleAsk(refused: string | null): void {
  const s = useMergeDialogStore.getState();
  const open = s.open;
  if (!open?.asked || s.running[pullRequestKey(open.pr.slug, open.pr.number)]?.seq === open.seq) return;
  answerAsked(open.asked, refused === null ? "declined" : "refused", refused ?? undefined);
  useMergeDialogStore.setState({ open: { ...open, asked: null } });
}

/** Answers the ask of the opening there, whose work an earlier try did: why, as unavailable (couldNotShow). */
function overtaken(why: string): void {
  const open = useMergeDialogStore.getState().open;
  if (!open?.asked) return;
  couldNotShow(open.asked, why);
  useMergeDialogStore.setState({ open: { ...open, asked: null } });
}

/** Whether the dialog shows pr now. */
function showing(s: MergeDialogState, key: string): boolean {
  return s.shown && s.open !== null && pullRequestKey(s.open.pr.slug, s.open.pr.number) === key;
}

function setRunning(key: string, what: { what: "merge" | "auto"; seq: number } | null): void {
  useMergeDialogStore.setState((s) => {
    const { [key]: _was, ...rest } = s.running;
    return { running: what === null ? rest : { ...rest, [key]: what } };
  });
}

/**
 * Closes the dialog: the user's Cancel, Escape or a click outside. A caller's ask hears the
 * refusal that the dialog shows (`refused`), else declined. A merge it started runs on.
 */
export function closeMergeDialog(refused: string | null = null): void {
  settleAsk(refused);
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

const METHODS: readonly MergeMethodView[] = ["merge", "squash", "rebase"];

/**
 * pr.merge with ask (its ShowView): the dialog for the pull request that the call names, with
 * what it gave filled in. A caller that waits names this window (stores/askedDialog).
 */
export function presentAskedMerge(params: Readonly<Record<string, string>> | undefined): void {
  const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
  const method = METHODS.find((m) => m === params?.method);
  const branch = params?.["delete-branch"];
  openAsked(params, () => useMergeDialogStore.getState().shown, (asked) => {
    if (pr === null) return "the call named no pull request";
    openMergeDialog(pr, { ...(params?.head && { head: params.head }), ...(method && { method }), ...(branch && { deleteBranch: branch === "true" }), asked });
    return null;
  });
}

/**
 * The dialog's confirm: pr.merge with what it shows (`head`: the commit on screen), `auto` for
 * Merge when ready. The dialog
 * asked, so the daemon does not ask again. On success it closes and the daemon's message is
 * toasted ("Merged #N (sha)", the branch's deletion under it); a refusal stays in the dialog,
 * about the pull request as it was (`facts`). A second press while one runs for that pull request
 * sends nothing, also from the dialog opened again for it. A caller's ask hears the result from
 * the daemon; a refusal that its opening no longer shows is told to it here (refused).
 */
export async function confirmMerge(method: MergeMethodView, deleteBranch: boolean, auto: boolean, head: string, facts: string): Promise<void> {
  const s = useMergeDialogStore.getState();
  const open = s.open;
  if (!open || !s.shown) return;
  const key = pullRequestKey(open.pr.slug, open.pr.number);
  if (s.running[key]) return;
  setRunning(key, { what: auto ? "auto" : "merge", seq: open.seq });
  useMergeDialogStore.setState({ refusal: null });
  const { asked } = open;
  const failed: { message: string | null } = { message: null };
  const res = await runCommandForResult("pr.merge", { ...mergeArgs(open.pr, method, deleteBranch, head, auto), ...askedArgs(asked) }, {
    quiet: true,
    asked: true,
    onError: (message) => {
      failed.message = message;
    },
    expected: () => true,
  });
  setRunning(key, null);
  const now = useMergeDialogStore.getState();
  // The opening that ran it is still the one there, shown or closed meanwhile.
  const mine = now.open?.seq === open.seq;
  // The dialog that shows this pull request now, the one that ran it or opened again for it,
  // takes the outcome; another pull request's is left alone.
  const here = showing(now, key);
  if (res) {
    if (autoMergeOn(res.resultJson)) notifyMergesWhenReady(open.pr);
    else {
      const message = res.message || `Merged #${String(open.pr.number)}`;
      const [title = message, ...rest] = message.split("; ");
      notify({ level: "success", title, ...(rest.length > 0 ? { description: rest.join("; ") } : {}) });
    }
    // The daemon answered the caller with this run.
    if (mine && now.open && asked) useMergeDialogStore.setState({ open: { ...now.open, asked: null } });
    // Opened again for a later caller, which watched this run: the user closed nothing, and it
    // hears that an earlier try did the work (unavailable), not a no.
    if (here && !mine) overtaken(auto ? `auto-merge of #${String(open.pr.number)} was turned on by an earlier try` : `#${String(open.pr.number)} was merged by an earlier try`);
    if (here) closeMergeDialog();
    return;
  }
  // Still in place for the caller to wait on, or told to it now that nothing shows it.
  if (asked && !(here && mine)) {
    answerAsked(asked, failed.message === null ? "declined" : "refused", failed.message ?? undefined);
    const after = useMergeDialogStore.getState().open;
    if (mine && after) useMergeDialogStore.setState({ open: { ...after, asked: null } });
  }
  if (here) {
    useMergeDialogStore.setState({ refusal: failed.message === null ? null : { message: failed.message, facts } });
    return;
  }
  if (failed.message !== null) notify({ level: "error", title: `Could not merge #${String(open.pr.number)}`, description: failed.message });
}

/** Whether pr.merge's result says that auto-merge was turned on (MergeOutcome.autoMerge), not that it merged. */
function autoMergeOn(json: string): boolean {
  try {
    return (JSON.parse(json) as { autoMerge?: boolean }).autoMerge === true;
  } catch {
    return false;
  }
}

/**
 * What Merge when ready says, wherever the dialog opened (the palette, a page's ask): no question
 * before it, and Turn off in its toast, which turns auto-merge off as the user's own call.
 */
function notifyMergesWhenReady(pr: PrRef): void {
  const off = () => void runCommandForResult("pr.auto-merge", { repo: pr.slug, number: String(pr.number), on: "false" }, { undo: true });
  notify({ level: "success", title: `#${String(pr.number)} merges when it is ready`, action: { label: "Turn off", onClick: off } });
}
