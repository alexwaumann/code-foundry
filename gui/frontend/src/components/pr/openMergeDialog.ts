/**
 * The merge dialog as a call opens it (components/pr/MergeDialog.tsx OpenMergeDialog): the palette's
 * Merge #142, the pick of a pull request to merge (stores/prPick.ts), and a caller's pr.merge with ask.
 */
import type { MergeMethodView } from "@/api/gh";
import { defineDialog, openDialog } from "@/lib/openDialog";
import { openAskedDialog, type AskedAnswer } from "@/stores/askedOpenDialog";
import { getUiContext } from "@/stores/context";
import { pullRequestDetail, pullRequestKey } from "@/stores/gh";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { OpenMergeDialog, type MergeDialogProps } from "./MergeDialog";

/** The window's merge dialog, for one pull request at a time. */
export const MergePullRequest = defineDialog(OpenMergeDialog);

/** What a caller of the merge dialog gives it (all optional). */
export interface MergeAsk {
  /** The commit the caller was shown, which the dialog holds the merge to; else the one it reads first. */
  head?: string;
  /** The caller's method, picked in the dialog first. */
  method?: MergeMethodView;
  /** Whether the Branch box starts checked; else yes. */
  deleteBranch?: boolean;
}

function mergeProps(pr: PrRef, ask: MergeAsk, asked: AskedAnswer | null): MergeDialogProps {
  const head = ask.head ?? pullRequestDetail(pullRequestKey(pr.slug, pr.number))?.pullRequest.headSha ?? "";
  return { pr, head, method: ask.method ?? null, deleteBranch: ask.deleteBranch ?? true, asked };
}

/** Opens the merge dialog for pr, with what the caller gives. Open already, it stays as the user left it, with the keyboard. */
export function openMergeDialog(pr: PrRef, ask: MergeAsk = {}): void {
  openDialog(MergePullRequest, mergeProps(pr, ask, null)).catch(() => undefined);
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
 * what it gave filled in. A caller that waits names this window (stores/askedOpenDialog.ts).
 */
export function presentAskedMerge(params: Readonly<Record<string, string>> | undefined): void {
  const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
  const method = METHODS.find((m) => m === params?.method);
  const branch = params?.["delete-branch"];
  const ask: MergeAsk = { ...(params?.head && { head: params.head }), ...(method && { method }), ...(branch && { deleteBranch: branch === "true" }) };
  openAskedDialog(params, MergePullRequest, (asked) => (pr === null ? "the call named no pull request" : mergeProps(pr, ask, asked)));
}
