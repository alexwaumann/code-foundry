import { useLayoutEffect, useRef } from "react";
import { useDraft, view, type DialogValue, type PullRequestTarget, type WindowDialog } from "@cf/view";
import type { useActions } from "./common.js";
import type { Detail } from "./data.js";
import { bodyStatus, ended, reviewAccess, verdicts, type ReviewDraft, type Verdict } from "./feedback.js";

export interface EditorProps {
  target: PullRequestTarget;
  detail: Detail;
  login: string;
  writable: boolean;
  actions: ReturnType<typeof useActions>;
}

// Made at the gesture, so that the dialog describes the exact snapshot the
// user saw. Abandon an outstanding prompt when its target changes.
export function usePrompt(actions: EditorProps["actions"], identity: string) {
  const active = useRef<AbortController | undefined>(undefined);
  useLayoutEffect(() => () => active.current?.abort(), [identity]);
  return (id: string, spec: Omit<WindowDialog, "id">, initial: Partial<DialogValue>, submit: (answer: DialogValue) => void,
    cancel?: (saved: boolean, discarded: boolean) => void) => {
    if (active.current || actions.busy) return;
    const dialogs = view.dialogs;
    if (!dialogs) {
      actions.fail("Update Code Foundry to use window dialogs.");
      return;
    }
    actions.clear();
    const request = new AbortController();
    active.current = request;
    void dialogs.open({ ...spec, id }, initial, { signal: request.signal }).then(result => {
      active.current = undefined;
      if (request.signal.aborted) return;
      if (result.ok) submit(result.data);
      else if (ended(result)) cancel?.(!!result.draftSaved, !!result.discarded);
      else actions.fail(result.error);
    });
  };
}

export function useFeedback(mode: "comment" | "review", detail: Detail | undefined, target: PullRequestTarget,
  login: string, writable: boolean, actions: EditorProps["actions"]) {
  const review = mode === "review";
  const pr = detail?.pullRequest;
  // What the reader has in front of them is of this commit, so the review is too.
  const head = detail?.commit.sha ?? "";
  const access = pr && detail && reviewAccess(detail, login);
  const [saved, save] = useDraft<ReviewDraft | null>(mode, null);
  const [pending, resume] = useDraft(mode + "-pending", false);
  const enabled = !!pr && !!access && writable && (!review || access.review);
  // A routine refresh must not close a dialog mid-sentence. Only a different
  // target invalidates the draft. Recheck authority at the moment of posting.
  const canPost = useRef(enabled);
  useLayoutEffect(() => { canPost.current = enabled; }, [enabled]);
  // A pull request that no longer takes reviews (closed, merged, or the request withdrawn from a
  // reader who cannot update it) closes the review, as the original's does; the draft stays.
  const stopped = review && !!access && !access.review;
  const prompt = usePrompt(actions, JSON.stringify([target.repo, target.number, head, login, stopped]));
  function open() {
    if (!enabled || !pr || !access) return;
    const context = (who: string, head: string) => "@" + who + (review ? " · " + head : "");
    const clean = (label: string) => label.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 500);
    prompt(mode, {
      kind: "compose", title: review ? "Review" : "Comment", subject: target.repo + " #" + target.number,
      description: clean(pr.title ?? "") || "Pull request", confirm: review ? "Submit review" : "Post comment",
      draftContext: context(login, head), markdown: true, placeholder: "Leave a comment…",
      ...(saved && { initialContext: context(saved.login, saved.head) }),
      ...(review && {
        choices: [
          { id: "comment", label: "Comment" },
          { id: "approve", label: "Approve", confirm: "Approve", optionalText: true, tone: "success", disabled: access.own, placeholder: "Leave a comment (optional)…" },
          { id: "request-changes", label: "Request changes", confirm: "Request changes", tone: "danger", disabled: access.own, placeholder: "What should change before merging?" },
        ],
        ...(access.own && { note: "You can only comment on your own pull request." }),
      }),
    }, { text: saved?.body ?? "", choice: review ? access.choose(saved?.verdict) : "" }, answer => {
      const verdict: Verdict = review && (answer.choice === "approve" || answer.choice === "request-changes") ? answer.choice : "comment";
      const { body, problem } = bodyStatus(answer.text, verdict);
      save({ body: answer.text, head, login, verdict });
      resume(false);
      if (!canPost.current) {
        actions.fail("Posting unavailable. Refresh and resume your draft.");
        return;
      }
      if (problem || (access.own && verdict !== "comment")) {
        actions.fail(problem || "You can only comment on your own pull request.");
        return;
      }
      void actions.run(mode, () => review
        ? view.invoke("pr.review", { ...target, verdict, body, head })
        : view.invoke("pr.comment", { ...target, body }), review ? verdicts[verdict].done : "Comment posted")
        .then(ok => { if (ok) save(null); });
    }, (kept, discarded) => {
      resume(kept);
      if (discarded) save(null);
    });
  }
  return { open, draft: pending || !!saved };
}
