import { Check, CircleX, Eye, FileDiff, MessageSquare, type LucideIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { DictationMic, DictationNote } from "@/components/compose/DictationMic";
import { useComposerDictation } from "@/components/compose/useComposerDictation";
import { useDictatedField } from "@/components/compose/useDictatedField";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { Tip } from "@/components/ui/tooltip";
import { LISTENING_PLACEHOLDER } from "@/lib/dictation";
import { composerKeyAction } from "@/lib/pr/keys";
import { canSubmit, disabledVerdicts, initialVerdict, OWN_PULL_REQUEST_NOTE, reviewDialogState, reviewFacts, reviewHint, VERDICT_SPECS, VERDICTS, yourReview, type Verdict } from "@/lib/pr/review";
import { cn } from "@/lib/utils";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { runCommand, runCommandForResult } from "@/stores/commands";
import { learnCorrections } from "@/stores/dictationLearning";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail, useViewerLogin } from "@/stores/gh";
import { pickToReview } from "@/stores/prPick";
import { closeReviewDialog, confirmReview, reviewDraft, reviewRunning, setReviewDraft, useReviewDialogStore, type ReviewDialogOpen } from "@/stores/reviewDialog";
import { PickAnother, PrDialogHeading } from "./PrDialogHeading";

/** The badge per verdict: its icon in the verdict's tone (Comment the review's eye, quiet). */
const badge: Record<Verdict, { icon: LucideIcon; className: string }> = {
  approve: { icon: Check, className: "bg-cf-success-surface text-cf-success-text" },
  "request-changes": { icon: CircleX, className: "bg-cf-error-surface text-cf-error-text" },
  comment: { icon: Eye, className: "bg-cf-surface-sunken text-cf-text-muted" },
};

/** The confirm's icon per verdict. */
const confirmIcon: Record<Verdict, LucideIcon> = { approve: Check, "request-changes": CircleX, comment: MessageSquare };

/**
 * The confirm per verdict: Approve the success fill (as the merge dialog's), Request changes
 * the error tone as text and an outline (never a filled destructive button), Comment the
 * primary button.
 */
const confirmClass: Record<Verdict, string> = {
  approve: "bg-cf-success text-cf-success-foreground hover:bg-cf-success/90",
  "request-changes": "border border-cf-error/40 bg-cf-error-surface text-cf-error-text hover:bg-cf-error/15",
  comment: "",
};

/**
 * The window's review dialog (stores/reviewDialog.ts), mounted in App: the verdict's icon in
 * its tone, "Review" over owner/repo #number and the pull request's title (PrDialogHeading), a
 * segmented Comment | Approve | Request changes, the commit the review is of beside Open diff,
 * a comment box, Cancel and a confirm in the verdict's words and tone. On the viewer's own pull request Approve and Request changes
 * are off and one line says why. The box has the keyboard; cmd+Enter submits, Escape cancels
 * (stopping dictation first). It watches the pull request while it shows and says under the box
 * why it cannot send (merged, closed, pushed to since it opened), and a refusal in place. The
 * text is the store's draft, so nothing is lost by closing it. Opened by the palette, it has Pick
 * another at the heading's right.
 */
export function ReviewDialogHost() {
  const open = useReviewDialogStore((s) => s.open);
  const shown = useReviewDialogStore((s) => s.shown);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  return open && <OpenReviewDialog key={open.seq} open={open} shown={shown} remember={remember} onCloseAutoFocus={onCloseAutoFocus} />;
}

function OpenReviewDialog({ open, shown, remember, onCloseAutoFocus }: { open: ReviewDialogOpen; shown: boolean; remember: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const { pr: prRef } = open;
  const key = pullRequestKey(prRef.slug, prRef.number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const viewer = useViewerLogin();
  const draft = useReviewDialogStore((s) => reviewDraft(s, prRef));
  const running = useReviewDialogStore((s) => reviewRunning(s, prRef));
  const refusal = useReviewDialogStore((s) => s.refusal);
  // The head it opened at: the caller's, else the first that it reads. The review is of it.
  const [first, setFirst] = useState(open.head);
  const head = detail?.pullRequest.headSha ?? "";
  if (first === "" && head !== "") setFirst(head);
  const moved = first !== "" && head !== "" && head !== first ? { from: first, to: head } : null;

  const pr = detail?.pullRequest;
  const disabled = pr ? disabledVerdicts(pr.author, viewer) : [];
  // With none picked, the verdict it starts on is fixed at its first read of the pull request and
  // the viewer, so that a refresh (a cached copy, then the user's newer review) does not change
  // what a press sends; after that only the user changes it. One that turns out not to be
  // allowed (their own pull request) goes to Comment, which waits for text.
  const [fixed, setFixed] = useState<Verdict | null>(null);
  if (fixed === null && detail && viewer !== "") setFixed(initialVerdict(null, yourReview(detail.reviewers, viewer), disabled));
  const verdict = initialVerdict(draft.verdict ?? fixed, null, disabled);
  const { text } = draft;
  const spec = VERDICT_SPECS[verdict];
  const state = reviewDialogState(prRef.number, detail, loadError, moved);
  const facts = reviewFacts(detail);
  // What the dialog says of its last try: a caller's ask that the user closes on it hears it.
  const shownRefusal = refusal && refusal.facts === facts ? refusal.message : null;
  const ready = state.sendable && running === null && canSubmit(verdict, text);
  const field = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const sending = useRef(false);
  const dictated = useDictatedField(field, {
    draft: `pr-review-dialog:${key}`,
    text,
    setText: (t) => {
      setReviewDraft(prRef, { text: t });
    },
  });
  const dictation = useComposerDictation({ draftKey: "pr-review-dialog", rootRef, primary: false, insert: dictated.insert });
  useLayoutEffect(() => {
    const el = field.current;
    if (el) {
      // Grows with the text (border-box) up to its max-height, then scrolls.
      el.style.height = "auto";
      el.style.height = `${String(el.scrollHeight + el.offsetHeight - el.clientHeight)}px`;
    }
  }, [text]);

  const submit = async () => {
    if (sending.current) return;
    sending.current = true;
    try {
      if (dictation.phase) {
        // Dictating: stop, let the last phrase land, then submit the text it made.
        await dictation.flush();
        await new Promise((r) => setTimeout(r, 0));
      }
      const now = reviewDraft(useReviewDialogStore.getState(), prRef);
      if (!state.sendable || !canSubmit(verdict, now.text) || disabled.includes(verdict)) return;
      learnCorrections(dictated.takeCorrections());
      await confirmReview(verdict, now.text, first, facts);
    } finally {
      sending.current = false;
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "Enter") return;
    const action = composerKeyAction(
      {
        key: e.key,
        shiftKey: e.shiftKey,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        isComposing: e.nativeEvent.isComposing,
        // Deprecated, but the only sign of WebKit's IME-confirming Enter (keys.ts).
        // oxlint-disable-next-line typescript/no-deprecated
        keyCode: e.nativeEvent.keyCode,
      },
      "cmd-enter",
    );
    if (action !== "send") return;
    e.preventDefault();
    e.stopPropagation();
    void submit();
  };

  const Badge = badge[verdict].icon;
  const ConfirmIcon = confirmIcon[verdict];
  const hint = state.sendable ? reviewHint(verdict, text) : "";
  return (
    <Dialog
      open={shown}
      onOpenChange={(next) => {
        if (!next) closeReviewDialog(shownRefusal);
      }}
    >
      <DialogContent
        ref={rootRef}
        className="max-w-md p-5"
        data-testid="pr-review-dialog"
        data-verdict={verdict}
        onOpenAutoFocus={(e) => {
          remember();
          e.preventDefault();
          const el = field.current;
          if (!el) return;
          el.focus();
          el.setSelectionRange(el.value.length, el.value.length);
        }}
        onCloseAutoFocus={onCloseAutoFocus}
        onEscapeKeyDown={(e) => {
          // Escape confirming an IME's text, or stopping dictation, is only that.
          if (e.isComposing || dictation.onEscape()) e.preventDefault();
        }}
        onKeyDown={onKeyDown}
      >
        <PrDialogHeading
          badge={
            <span className={cn("flex size-8 shrink-0 items-center justify-center rounded-full", badge[verdict].className)} data-testid="pr-review-dialog-badge" aria-hidden>
              <Badge className="size-4" />
            </span>
          }
          heading="Review"
          slug={prRef.slug}
          number={prRef.number}
          prTitle={pr?.title ?? ""}
          testId="pr-review-dialog"
          action={
            open.repick && (
              <PickAnother
                onClick={() => {
                  // The draft stays: Review #N again finds it.
                  closeReviewDialog(shownRefusal);
                  pickToReview();
                }}
                testId="pr-review-dialog-pick"
              />
            )
          }
        />
        <div className="mt-3 flex flex-col gap-1.5">
          <RadioGroup
            variant="segmented"
            size="sm"
            aria-label="Verdict"
            value={verdict}
            onValueChange={(v) => {
              const next = VERDICTS.find((x) => x === v);
              if (next) setReviewDraft(prRef, { verdict: next });
            }}
            className="flex-wrap"
          >
            {VERDICTS.map((v) => (
              <RadioGroupChoice key={v} value={v} disabled={disabled.includes(v)} data-testid={`pr-review-dialog-${v}`}>
                {VERDICT_SPECS[v].title}
              </RadioGroupChoice>
            ))}
          </RadioGroup>
          {disabled.length > 0 && (
            <p className="text-caption" data-testid="pr-review-dialog-own">
              {OWN_PULL_REQUEST_NOTE}
            </p>
          )}
          <div className="flex min-w-0 items-center gap-2">
            {first !== "" && pr && (
              // The commit the review is of: the one it opened on, which the daemon holds it to.
              <p className="min-w-0 truncate text-caption" data-testid="pr-review-dialog-commit">
                Of commit <span className="text-code">{first.slice(0, 7)}</span> on <span className="text-code">{pr.headRef}</span>
              </p>
            )}
            <Button
              variant="ghost"
              size="xs"
              className="ml-auto shrink-0"
              onClick={() => {
                // The diff beside the pull request; the draft waits for the next open.
                closeReviewDialog(shownRefusal);
                void runCommand("diff.open", { repo: prRef.slug, number: String(prRef.number) });
              }}
              data-testid="pr-review-dialog-diff"
            >
              <FileDiff aria-hidden />
              Open diff
            </Button>
          </div>
        </div>
        <Textarea
          ref={field}
          rows={4}
          value={text}
          aria-label="Review comment"
          aria-describedby="pr-review-dialog-hint"
          placeholder={dictation.listening ? LISTENING_PLACEHOLDER : spec.placeholder}
          className="mt-3 max-h-[calc(10lh+1rem+2px)] min-h-0 resize-none overflow-y-auto text-body-sm"
          data-testid="pr-review-dialog-input"
          onChange={(e) => {
            dictated.edit(e.target.value);
          }}
        />
        {state.line && (
          <p className={cn("mt-3 text-caption", state.warn && "text-cf-warning-text")} data-testid="pr-review-dialog-reason">
            {state.line}
          </p>
        )}
        {shownRefusal !== null && (
          <p className="mt-3 text-caption text-cf-error-text" role="alert" data-testid="pr-review-dialog-error">
            {shownRefusal}
          </p>
        )}
        <div className="mt-4 flex min-w-0 items-center gap-2">
          <Tip label={hint} whenTruncated align="start">
            <span id="pr-review-dialog-hint" className="min-w-0 truncate text-caption-sm" data-testid="pr-review-dialog-hint">
              {hint}
            </span>
          </Tip>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            <DictationMic dictation={dictation} />
            {state.offerRetry && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => {
                  if (detail === null) pullRequestDetailResource.invalidate(key);
                  else void runCommandForResult("pr.get", { repo: prRef.slug, number: String(prRef.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
                }}
                data-testid="pr-review-dialog-retry"
              >
                Try again
              </Button>
            )}
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                closeReviewDialog(shownRefusal);
              }}
              data-testid="pr-review-dialog-cancel"
            >
              Cancel
            </Button>
            <Button
              size="sm"
              disabled={!ready && !(dictation.listening && state.sendable && running === null)}
              className={confirmClass[verdict]}
              aria-label={`${spec.confirm} #${String(prRef.number)}`}
              onClick={() => void submit()}
              data-testid="pr-review-dialog-confirm"
            >
              <ConfirmIcon aria-hidden />
              {running !== null ? VERDICT_SPECS[running].busy : spec.confirm}
            </Button>
          </div>
        </div>
        <DictationNote dictation={dictation} className="mt-2" />
      </DialogContent>
    </Dialog>
  );
}
