import { createContext, useContext, useRef, useState, type ReactNode } from "react";
import { Check, CornerUpLeft, MessageSquare, Send } from "lucide-react";
import type { EmberTaskView } from "@/api/ember";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { decisions, resultKey, reviewMessage, type Decision, type reviewIndex } from "@/lib/emberReviewDecision";
import { cn } from "@/lib/utils";
import { runCommandForResult } from "@/stores/commands";
import { useEmberEnabled, useEmberStore } from "@/stores/ember";
import { THREAD_COMMANDS, threadContext } from "@/stores/threadActions";
import { jumpToRequestItem } from "./requestJump";

const EmberReviewsContext = createContext<ReturnType<typeof reviewIndex>>(new Map());

export function EmberReviews({ reviews, children }: { reviews: ReturnType<typeof reviewIndex>; children: ReactNode }) {
  return <EmberReviewsContext.Provider value={reviews}>{children}</EmberReviewsContext.Provider>;
}

const icons = { approve: Check, changes: CornerUpLeft, comment: MessageSquare };
const labels = { approve: "Approve", changes: "Request changes", comment: "Give feedback" };

export function ReviewStatus({ threadId, task }: { threadId: string; task: EmberTaskView }) {
  const status = useContext(EmberReviewsContext).get(resultKey(task));
  if (!status || task.state !== "done") return null;
  const Icon = icons[status.action];
  return (
    <button type="button" data-testid="ember-review-status" className={cn(
      "flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-caption-sm hover:underline",
      !status.queued && status.action === "approve" && "text-cf-success-text",
      !status.queued && status.action === "changes" && "text-cf-warning-text",
    )} onClick={() => { void jumpToRequestItem(threadId, status.itemId); }}>
      <Icon aria-hidden className="size-3.5 shrink-0" />{status.queued ? "Review queued" : decisions[status.action]}
      {task.parentId && <span className="truncate">· {task.title}</span>}
    </button>
  );
}

type ReviewProps = { threadId: string; task: EmberTaskView; onSent?: () => void; preview?: string };
type ReviewDraft = { action: "comment" | "changes"; note: string };

/** Switching pieces within one review preserves the separate notes for each revision. */
export function EmberReviewActions(props: ReviewProps) {
  const [drafts, setDrafts] = useState<Record<string, ReviewDraft | undefined>>({});
  return (
    <ReviewEditor key={props.task.id} {...props} drafts={drafts} update={(key, draft) => {
      setDrafts((old) => ({ ...old, [key]: draft }));
    }} />
  );
}

function ReviewEditor({ threadId, task, onSent, preview, drafts, update }: ReviewProps & {
  drafts: Readonly<Record<string, ReviewDraft | undefined>>; update: (key: string, draft?: ReviewDraft) => void;
}) {
  const enabled = useEmberEnabled();
  const [version] = useState(() => resultKey(task));
  const draft = drafts[version];
  const edit = (value?: ReviewDraft) => { update(version, value); };
  const action = draft?.action;
  const note = draft?.note ?? "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const sending = useRef(false);
  const status = useContext(EmberReviewsContext).get(version);
  const current = useEmberStore(({ board }) => board?.tasks.find((t) => t.id === task.id));
  const disconnected = useEmberStore((s) => !!s.error);
  if (!enabled) return null;
  if (disconnected || current?.state !== "done" || resultKey(current) !== version) {
    return (
      <div className="space-y-2 border-t px-4 py-3">
        <p className="text-caption text-cf-warning-text" role="alert">
          {disconnected ? "Review will be available when the board reconnects." : "The result changed. Reopen it before reviewing."}
        </p>
        {note && <Textarea readOnly aria-label="Unsent feedback" value={note} />}
      </div>
    );
  }
  async function send(choice: Decision) {
    if (sending.current || (choice !== "approve" && !note.trim())) return;
    const board = useEmberStore.getState().board;
    const latest = board?.tasks.find((t) => t.id === task.id);
    if (useEmberStore.getState().error || board?.status.threadId !== threadId || latest?.state !== "done" || resultKey(latest) !== version) {
      setError("The result changed. Reopen it before reviewing.");
      return;
    }
    sending.current = true;
    setBusy(true);
    setError("");
    const request = board.requests?.find((r) => r.taskIds.includes(latest.parentId || latest.id));
    const args = reviewMessage(latest, request?.id, choice, choice === "approve" ? "" : note);
    const result = await runCommandForResult(THREAD_COMMANDS.send, { id: threadId, ...args }, { ctx: threadContext(threadId), quiet: true });
    if (result) {
      // The modal closes. In Preview keep the button locked until the
      // resident stream delivers the receipt, including a queued review.
      onSent?.();
    } else {
      setError("Review wasn’t sent. Try again.");
      sending.current = false;
      setBusy(false);
    }
  }
  if (preview) return (
    <div className="mt-auto shrink-0 space-y-1 border-t border-cf-divider px-4 py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="min-w-28 flex-1 text-caption text-cf-text-muted">
          {status?.queued ? "Waiting for Ember to read your review." : "Approval applies to this result only. Nothing is published."}
        </p>
        <Button type="button" size="sm" disabled={busy || status?.queued || status?.action === "approve"} onClick={() => { void send("approve"); }}>
          <Check aria-hidden />{status?.action === "approve" && !status.queued ? "Approved" : "Approve"} {preview}
        </Button>
      </div>
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
    </div>
  );
  return (
    <div className="@container shrink-0 space-y-2 border-t border-cf-divider px-4 py-3" data-testid="ember-review-actions">
      {action && <Textarea autoFocus aria-label={labels[action]} rows={2} className="max-h-28 resize-none"
        placeholder={action === "changes" ? "What should Ember change?" : "What should Ember know?"}
        disabled={busy} value={note} onChange={(e) => { edit({ action, note: e.target.value }); }} />}
      <div className="flex flex-wrap items-center justify-end gap-2 @max-[540px]:[&>button]:px-2 @max-[540px]:[&>button]:text-body-sm">
        <p className="mr-auto min-w-36 flex-1 text-caption text-cf-text-muted @max-[540px]:basis-full">
          {status?.queued ? "Waiting for Ember to read your review." : action === "comment" ? "Send a note without asking for changes." :
            action === "changes" ? "Ember will get your revision request." : "Approval accepts this result only. Nothing is merged or published."}
        </p>
        {action ? <>
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => { edit(); setError(""); }}>Cancel</Button>
          <Button type="button" size="sm" disabled={busy || !note.trim()} onClick={() => { void send(action); }}>
            <Send aria-hidden />{action === "changes" ? "Send request" : "Send feedback"}
          </Button>
        </> : <>
          <Button type="button" size="sm" variant="ghost" disabled={busy || status?.queued} onClick={() => { edit({ action: "comment", note: "" }); }}>Feedback</Button>
          <Button type="button" size="sm" variant="outline" disabled={busy || status?.queued} onClick={() => { edit({ action: "changes", note: "" }); }}>Request changes</Button>
          <Button type="button" size="sm" disabled={busy || status?.queued || status?.action === "approve"} onClick={() => { void send("approve"); }}>
            <Check aria-hidden className="@max-[370px]:hidden" />{status?.action === "approve" && !status.queued ? "Approved" : "Approve"}
          </Button>
        </>}
      </div>
      {error && <p role="alert" className="text-caption text-cf-warning-text">{error}</p>}
    </div>
  );
}
