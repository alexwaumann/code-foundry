/**
 * The Request a Review dialog as a call opens it (./RequestReviewDialog.tsx): the palette's Request
 * a Review on #142, Request a Review… after a pick (stores/prPick.ts), and a caller's
 * pr.request-review with ask, with the login it gives picked already, such as the Pull Request
 * page's "+" by Reviewers. One per window, for one pull request at a time; open already, it stays
 * as the user left it, with the keyboard, and a caller's ask hears busy.
 */
import type { ReviewerKindView } from "@/api/gh";
import { defineDialog, openDialog } from "@/lib/openDialog";
import type { Reviewer } from "@/lib/pr/reviewerPick";
import { openAskedDialog, type AskedAnswer } from "@/stores/askedOpenDialog";
import { getUiContext } from "@/stores/context";
import { prRefOf, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { OpenRequestReviewDialog, type RequestReviewProps } from "./RequestReviewDialog";

/** The window's Request a Review dialog. */
export const RequestReview = defineDialog(OpenRequestReviewDialog);

/** What a caller of the dialog gives it (all optional). */
export interface RequestReviewAsk {
  /** Somebody picked already: a login, or "org/team" with kind team. */
  login?: string;
  kind?: ReviewerKindView;
}

function requestProps(pr: PrRef, ask: RequestReviewAsk, asked: AskedAnswer | null): RequestReviewProps {
  const login = ask.login?.trim() ?? "";
  const picked: Reviewer[] = login === "" ? [] : [{ login, kind: ask.kind ?? (login.includes("/") ? "team" : "user"), name: "" }];
  return { pr, picked, asked };
}

/** Opens the dialog for pr, with what the caller gives (RequestReviewAsk). */
export function openRequestReviewDialog(pr: PrRef, ask: RequestReviewAsk = {}): void {
  openDialog(RequestReview, requestProps(pr, ask, null)).catch(() => undefined);
}

/** The palette's Request a Review on #142: the dialog for the pull request in front of the user; false with none, so that the palette asks for the arguments. */
export function presentRequestReview(): boolean {
  const pr = prRefOf(getUiContext().activePullRequest ?? "");
  if (pr === null) return false;
  openRequestReviewDialog(pr);
  return true;
}

/** pr.request-review with ask (its ShowView): the dialog for the pull request that the call names, with its login picked. */
export function presentAskedRequestReview(params: Readonly<Record<string, string>> | undefined): void {
  const pr = prRefOfTab({ params: { slug: params?.repo ?? "", number: params?.number ?? "" } });
  const kind = params?.kind === "team" ? "team" : params?.kind === "user" ? "user" : undefined;
  const ask: RequestReviewAsk = { ...(params?.login && { login: params.login }), ...(kind && { kind }) };
  openAskedDialog(params, RequestReview, (asked) => (pr === null ? "the call named no pull request" : requestProps(pr, ask, asked)));
}
