import { useEffect, useRef, useState } from "react";
import { CircleCheck, CircleX, Eye, MessageSquare } from "@cf/icons";
import { Button } from "@cf/ui";
import { useDraft, useResource, view, type DialogValue, type PullRequestTarget } from "@cf/view";

type Verdict = "comment" | "approve" | "request-changes";
const given: Partial<Record<string, { verdict: Verdict; label: string; icon: typeof Eye }>> = {
  approved: { verdict: "approve", label: "You approved", icon: CircleCheck },
  "changes-requested": { verdict: "request-changes", label: "You requested changes", icon: CircleX },
  commented: { verdict: "comment", label: "You commented", icon: MessageSquare },
};

const fields = [
  "viewer.canUpdate", "pullRequest.state", "pullRequest.title", "pullRequest.author.login",
  "reviewers.items.login", "reviewers.items.kind", "reviewers.items.requested", "reviewers.items.state",
] as const;

/** The reader's review of the pull request, written in the app's dialog. Shown to those that GitHub takes one from. It is of `head`, the commit whose diff they see, whatever was pushed since. */
export function Review({ target, head, onProblem }: { target: PullRequestTarget; head: string | undefined; onProblem: (problem: string) => void }) {
  const login = useResource("pr.viewer", {}, ["account.login"]).data?.account?.login.toLowerCase() ?? "";
  const detail = useResource("pr.detail", target, fields).data;
  const [draft, setDraft] = useDraft<DialogValue | null>("review", null);
  const [busy, setBusy] = useState(false);
  const asking = useRef<AbortController | null>(null);
  useEffect(() => () => asking.current?.abort(), []);
  const pr = detail?.pullRequest;
  const me = login ? detail?.reviewers.items.find((one) => one.kind === "user" && one.login.toLowerCase() === login) : undefined;
  if (head === undefined || !pr || pr.state !== "open" || !view.dialogs || !(detail.viewer.canUpdate || me?.requested)) return null;
  const mine = me?.requested ? undefined : given[me?.state ?? ""];
  const own = login !== "" && pr.author.login?.toLowerCase() === login;

  const write = async (dialogs: NonNullable<typeof view.dialogs>) => {
    if (asking.current) return;
    onProblem("");
    const { signal } = asking.current = new AbortController();
    const forget = dialogs.register("review", {
      kind: "compose", title: "Review", subject: `${target.repo} #${target.number}`, description: pr.title.slice(0, 500) || "Pull request", confirm: "Submit comment", markdown: true,
      draftContext: `@${login} · ${head}`, placeholder: "Leave a comment",
      choices: [
        { id: "comment", label: "Comment", confirm: "Submit comment", placeholder: "Leave a comment" },
        { id: "approve", label: "Approve", confirm: "Approve", tone: "success", optionalText: true, disabled: own, placeholder: "Optional comment" },
        { id: "request-changes", label: "Request changes", confirm: "Request changes", tone: "danger", disabled: own, placeholder: "What needs to change before this merges?" },
      ],
      ...(own && { note: "You can’t approve or request changes on your own pull request." }),
    });
    const answer = await dialogs.open("review", draft ?? { text: "", choice: own ? "comment" : mine?.verdict ?? "approve" }, { signal });
    forget();
    asking.current = null;
    if (signal.aborted) return;
    if (!answer.ok) {
      if (answer.discarded) setDraft(null);
      else if (answer.code !== "declined" && answer.code !== "cancelled") onProblem(answer.error);
      return;
    }
    // Kept until GitHub has it.
    setDraft(answer.data);
    setBusy(true);
    const result = await view.invoke("pr.review", { ...target, verdict: answer.data.choice as Verdict, body: answer.data.text.trim(), headSha: head });
    setBusy(false);
    if (result.ok) setDraft(null);
    else onProblem(result.error);
  };
  const Icon = mine?.icon ?? Eye;
  return <Button size="xs" variant={me?.requested ? "default" : "outline"} className={`review ${mine?.verdict ?? ""}`} aria-haspopup="dialog" disabled={busy} onClick={() => void write(view.dialogs!)}>
    <Icon />{busy ? "Submitting…" : mine?.label ?? "Review"}
  </Button>;
}
