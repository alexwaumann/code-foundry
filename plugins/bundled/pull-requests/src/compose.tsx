import { useLayoutEffect, useRef } from "react";
import { useDraft, view, type DialogValue, type PullRequestTarget, type WindowDialog } from "@cf/view";
import type { useActions } from "./common.js";
import type { Detail } from "./data.js";
import { bodyStatus, ended, type CommentDraft } from "./feedback.js";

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

/**
 * The ⋯ menu's Comment: a comment on the pull request, written in a window dialog of this page's
 * own, its draft kept in this tab. A review is the app's review dialog's (pr.review with ask).
 */
export function useComment(detail: Detail | undefined, target: PullRequestTarget, login: string, writable: boolean, actions: EditorProps["actions"]) {
  const pr = detail?.pullRequest;
  // What the reader has in front of them is of this commit.
  const head = detail?.commit.sha ?? "";
  const [saved, save] = useDraft<CommentDraft | null>("comment", null);
  const [pending, resume] = useDraft("comment-pending", false);
  const enabled = !!pr && writable;
  // A routine refresh must not close a dialog mid-sentence. Only a different
  // target invalidates the draft. Recheck authority at the moment of posting.
  const canPost = useRef(enabled);
  useLayoutEffect(() => { canPost.current = enabled; }, [enabled]);
  const prompt = usePrompt(actions, JSON.stringify([target.repo, target.number, head, login]));
  function open() {
    if (!enabled || !pr) return;
    const clean = (label: string) => label.replace(/[\p{Cc}\p{Cf}]/gu, " ").trim().slice(0, 500);
    prompt("comment", {
      kind: "compose", title: "Comment", subject: target.repo + " #" + target.number,
      description: clean(pr.title ?? "") || "Pull request", confirm: "Post comment",
      draftContext: "@" + login, markdown: true, placeholder: "Leave a comment…",
      ...(saved && { initialContext: "@" + saved.login }),
    }, { text: saved?.body ?? "", choice: "" }, answer => {
      const { body, problem } = bodyStatus(answer.text);
      save({ body: answer.text, login });
      resume(false);
      if (!canPost.current) {
        actions.fail("Posting unavailable. Refresh and resume your draft.");
        return;
      }
      if (problem) {
        actions.fail(problem);
        return;
      }
      void actions.run("comment", () => view.invoke("pr.comment", { ...target, body }), "Comment posted")
        .then(ok => { if (ok) save(null); });
    }, (kept, discarded) => {
      resume(kept);
      if (discarded) save(null);
    });
  }
  return { open, draft: pending || !!saved };
}
