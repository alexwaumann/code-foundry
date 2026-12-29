import { useState } from "react";
import { CircleCheck, CircleX, Eye, MessageSquare } from "@cf/icons";
import { Button } from "@cf/ui";
import { useDraft, useResource, view, type PullRequestTarget } from "@cf/view";

type Verdict = "comment" | "approve" | "request-changes";
const given: Partial<Record<string, { verdict: Verdict; label: string; icon: typeof Eye }>> = {
  approved: { verdict: "approve", label: "You approved", icon: CircleCheck },
  "changes-requested": { verdict: "request-changes", label: "You requested changes", icon: CircleX },
  commented: { verdict: "comment", label: "You commented", icon: MessageSquare },
};

const verdicts: readonly string[] = ["comment", "approve", "request-changes"];

/** The text and verdict of a review that an earlier version of this view kept ("review"), for the app's dialog. */
function handed(kept: unknown): { body?: string; verdict?: Verdict } {
  if (typeof kept !== "object" || kept === null) return {};
  const { text, choice } = kept as Record<string, unknown>;
  if (typeof text !== "string" || !text.trim()) return {};
  return { body: text, ...(typeof choice === "string" && verdicts.includes(choice) && { verdict: choice as Verdict }) };
}

const fields = ["viewer.canUpdate", "pullRequest.state", "reviewers.items.login", "reviewers.items.kind", "reviewers.items.requested", "reviewers.items.state"] as const;

/**
 * The ends of the wait that are no error to say: the user's no, also after a refusal the dialog
 * showed, and a wait that ended while the dialog is still the user's (timeout) or its review is
 * still sent (running). The dialog says what comes of it.
 */
const quiet: readonly string[] = ["declined", "cancelled", "timeout", "running"];

/**
 * The reader's review of the pull request, in the app's review dialog (pr.review with ask), which
 * keeps the draft and says what GitHub did. Shown to those that GitHub takes one from. It is of
 * `head`, the commit whose diff they see: the dialog says so at once when it is no longer the head.
 */
export function Review({ target, head, onProblem }: { target: PullRequestTarget; head: string | undefined; onProblem: (problem: string) => void }) {
  const login = useResource("pr.list", { relation: "authored" }, { select: ["account.login"] }).data?.account?.login.toLowerCase() ?? "";
  const detail = useResource("pr.get", target, { select: fields }).data;
  const [asking, setAsking] = useState(false);
  // A review this view kept itself before (a send that failed) goes to the app's dialog once, as
  // the text it starts with when it has none of the user's.
  const [oldReview, dropOldReview] = useDraft<unknown>("review", null);
  const pr = detail?.pullRequest;
  const me = login ? detail?.reviewers.items.find((one) => one.kind === "user" && one.login.toLowerCase() === login) : undefined;
  if (head === undefined || !pr || pr.state !== "open" || !(detail.viewer.canUpdate || me?.requested)) return null;
  const mine = me?.requested ? undefined : given[me?.state ?? ""];

  const review = async () => {
    if (asking) return;
    onProblem("");
    setAsking(true);
    const result = await view.invoke("pr.review", { ...target, head, ...handed(oldReview) }, { ask: true });
    setAsking(false);
    if (oldReview && (result.ok || quiet.includes(result.code))) dropOldReview(null);
    if (!result.ok && !quiet.includes(result.code)) onProblem(result.error);
  };
  const Icon = mine?.icon ?? Eye;
  return <Button size="xs" variant={me?.requested ? "default" : "outline"} className={`review ${mine?.verdict ?? ""}`} aria-haspopup="dialog" disabled={asking} aria-busy={asking || undefined} onClick={() => void review()}>
    <Icon />{mine?.label ?? "Review"}
  </Button>;
}
