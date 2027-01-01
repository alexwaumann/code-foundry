import { Dialog, DialogBody, DialogButton, DialogButtons, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogNotice, DialogSubtitle, DialogTitle, Textarea } from "@cf/ui";
import { useState } from "react";
import { useDraft, view, type PullRequestTarget, type PullRequestTaskResult } from "@cf/view";
import { toast, type useActions } from "./common.js";
import { ended } from "./feedback.js";

type Actions = ReturnType<typeof useActions>;

/**
 * Ask about this pull request: the page's own dialog, over the whole app. Its Ask in new thread
 * hands the question to pr.task's ask, which starts a thread of its own with it, as the page's
 * other task buttons do: the page stays, and a toast says where it went, with Open. The question
 * is the page's draft until a thread started with it, however the dialog closed; a start that
 * fails keeps the dialog open with the text and says why.
 */
export function AskDialog({ open, onOpenChange, target, title, actions }: {
  open: boolean; onOpenChange: (open: boolean) => void; target: PullRequestTarget; title: string; actions: Actions;
}) {
  const [question, setQuestion] = useDraft("question", "");
  const [failed, setFailed] = useState("");
  const starting = actions.busy === "ask";
  const text = question.trim();
  function ask() {
    if (!text || actions.busy) return;
    setFailed("");
    void actions.run("ask", () => view.invoke("pr.task", { ...target, kind: "ask", text }), (_message, data: PullRequestTaskResult | null) => {
      // What the user wrote on since it was sent stays.
      setQuestion(now => now === question ? "" : now);
      onOpenChange(false);
      if (data?.threadId) toast("Started “Ask about #" + target.number + "”", "success", { thread: data.threadId });
    }, result => {
      if (!ended(result) && !result.ok) setFailed(result.error);
      return true;
    });
  }
  // While the thread starts, it stays: a close then would leave the question's fate unseen.
  return <Dialog open={open} onOpenChange={onOpenChange} onBeforeClose={() => !starting}>
    <DialogContent>
      <DialogHeader>
        <DialogTitle>Ask about this pull request</DialogTitle>
        <DialogSubtitle>
          <span>{target.repo} <span className="number">#{target.number}</span></span>
          <DialogDescription className="named">{title}</DialogDescription>
        </DialogSubtitle>
      </DialogHeader>
      <DialogBody>
        {/* The size of the app's own Comment dialog's field (PrTextDialog). */}
        <Textarea aria-label="Question" placeholder="What would you like to know?" rows={4} value={question} className="text-body-sm"
          onChange={e => setQuestion(e.target.value)} />
      </DialogBody>
      {failed && <DialogNotice tone="error">{"Couldn’t start the thread: " + failed}</DialogNotice>}
      <DialogButtons>
        <DialogClose asChild><DialogButton disabled={starting}>Cancel</DialogButton></DialogClose>
        <DialogButton main disabled={!starting && (!text || !!actions.busy)} pending={starting} pendingLabel="Starting…" onClick={ask}>Ask in new thread</DialogButton>
      </DialogButtons>
    </DialogContent>
  </Dialog>;
}
