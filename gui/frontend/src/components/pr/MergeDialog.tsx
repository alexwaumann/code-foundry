import { GitMerge, Zap } from "lucide-react";
import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { MergeMethodView, PullRequestDetailView } from "@/api/gh";
import { useArmed } from "@/components/confirm/useArmed";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { branchDelete, defaultMergeMethod, MERGE_BUSY_LABELS, MERGE_BUTTON_LABELS, MERGE_SHORT_LABELS, mergeDialogState, mergeFacts, mergeMethodsOf, mergeOutcome, type MergeDialogState } from "@/lib/pr/merge";
import { cn } from "@/lib/utils";
import { useKeyboardReturn } from "@/shell/keyboardReturn";
import { runCommandForResult } from "@/stores/commands";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import { setMergeMethodDefault, useMergeMethodDefault } from "@/stores/mergeDefaults";
import { closeMergeDialog, confirmMerge, mergeRunning, setMergeDialogMethod, useMergeDialogStore, type MergeDialogOpen } from "@/stores/mergeDialog";
import { openPullRequestInPanel } from "@/stores/prPanel";
import { pickToMerge } from "@/stores/prPick";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { PickAnother, PrDialogHeading } from "./PrDialogHeading";

/** The merge dialog's confirm: the merge button's success fill (SplitButton's tone). */
const successButton = "bg-cf-success text-cf-success-foreground hover:bg-cf-success/90";

/** One labelled row of the summary. */
function Row({ label, children, testId }: { label: string; children: React.ReactNode; testId: string }) {
  return (
    <div className="flex min-h-9 items-center gap-2.5 px-2.5 py-1.5" data-testid={testId}>
      <span className="w-14 shrink-0 text-caption">{label}</span>
      {children}
    </div>
  );
}

const short = (sha: string): string => sha.slice(0, 7);

/**
 * The app's merge dialog, asked before pr.merge runs and instead of the command's own question
 * (`asked`): a calm dialog, the merge icon in the success tone, titled with the method alone,
 * then owner/repo #number and the pull request's title (PrDialogHeading). Its rows say where
 * it merges (and what the method does to the commits), from which branch, how (the methods the
 * repository allows; a pick there is the repository's default at once), and whether origin's
 * branch goes (only when it can, and not for Merge when ready: GitHub's auto-merge deletes
 * none). `state` (lib/pr/merge.ts mergeDialogState) is why it cannot merge now and what it
 * offers instead, or what is worth knowing: said under the rows, and the confirm is off or
 * becomes Merge when ready. `moved` says the head moved since it opened. A refusal is said in
 * place. The confirm has the keyboard, and takes no press until `armed`: Enter merges, Escape
 * cancels. Opened by the palette, it has Pick another (`onPickAnother`) at the heading's right.
 */
export function MergeDialog({
  prRef,
  open,
  onOpenChange,
  detail,
  state,
  methods,
  method,
  onMethod,
  deletable,
  deleteBranch,
  onDeleteBranch,
  moved,
  refusal,
  running,
  armed,
  cancelRef,
  confirmRef,
  onOpenPullRequest,
  onRetry,
  onPickAnother,
  onOpenAutoFocus,
  onCloseAutoFocus,
  onConfirm,
}: {
  prRef: PrRef;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** null until it is read (state says so). */
  detail: PullRequestDetailView | null;
  state: MergeDialogState;
  methods: readonly MergeMethodView[];
  method: MergeMethodView;
  onMethod: (m: MergeMethodView) => void;
  deletable: boolean;
  deleteBranch: boolean;
  onDeleteBranch: (v: boolean) => void;
  /** The head it opened at and the one it has now, when they differ. */
  moved: { from: string; to: string } | null;
  refusal: string | null;
  running: "merge" | "auto" | null;
  armed: boolean;
  cancelRef?: React.Ref<HTMLButtonElement>;
  confirmRef?: React.Ref<HTMLButtonElement>;
  onOpenPullRequest: () => void;
  onRetry: () => void;
  /** The palette opened it: Pick another goes back to its pick. */
  onPickAnother?: (() => void) | undefined;
  onOpenAutoFocus?: (e: Event) => void;
  /** Where the keyboard goes as it closes: it has no trigger, so Radix would leave it on <body>. */
  onCloseAutoFocus?: (e: Event) => void;
  onConfirm: () => void;
}) {
  const pr = detail?.pullRequest;
  const deleteId = useId();
  const auto = state.confirm === "auto";
  const waiting = !armed || running !== null;
  const confirmLabel = running === "auto" ? "Turning on auto-merge…" : running === "merge" ? MERGE_BUSY_LABELS[method] : auto ? "Merge when ready" : MERGE_BUTTON_LABELS[method];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md p-5" data-testid="pr-merge-dialog" onOpenAutoFocus={onOpenAutoFocus} onCloseAutoFocus={onCloseAutoFocus}>
        <PrDialogHeading
          badge={
            <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-cf-success-surface text-cf-success-text" aria-hidden>
              <GitMerge className="size-4" />
            </span>
          }
          heading={MERGE_BUTTON_LABELS[method]}
          slug={prRef.slug}
          number={prRef.number}
          prTitle={pr?.title ?? ""}
          testId="pr-merge-dialog"
          action={onPickAnother && <PickAnother onClick={onPickAnother} testId="pr-merge-dialog-pick" />}
        />
        {detail && pr && (
          <div className="mt-3 divide-y divide-cf-border rounded-lg border border-cf-border" data-testid="pr-merge-dialog-summary">
            <Row label="Into" testId="pr-merge-dialog-into">
              <span className="min-w-0 truncate text-code">{pr.baseRef}</span>
              <span className="ml-auto shrink-0 text-caption" data-testid="pr-merge-dialog-outcome">
                {mergeOutcome(method, detail.commitCount)}
              </span>
            </Row>
            <Row label="From" testId="pr-merge-dialog-from">
              <span className="min-w-0 text-code [overflow-wrap:anywhere]">{pr.headRef}</span>
            </Row>
            <Row label="Method" testId="pr-merge-dialog-method">
              <RadioGroup
                variant="segmented"
                size="sm"
                aria-label="Merge method"
                value={method}
                onValueChange={(v) => {
                  const m = methods.find((x) => x === v);
                  if (m) onMethod(m);
                }}
                className="flex-wrap"
              >
                {methods.map((m) => (
                  <RadioGroupChoice key={m} value={m} data-testid={`pr-merge-dialog-method-${m}`}>
                    {MERGE_SHORT_LABELS[m]}
                  </RadioGroupChoice>
                ))}
              </RadioGroup>
            </Row>
            {deletable && !auto && (
              <Row label="Branch" testId="pr-merge-dialog-branch">
                <Checkbox
                  id={deleteId}
                  checked={deleteBranch}
                  onCheckedChange={(v) => {
                    onDeleteBranch(v === true);
                  }}
                  data-testid="pr-merge-dialog-delete-branch"
                />
                <label htmlFor={deleteId} className="text-label">
                  Delete it on GitHub after merging
                </label>
              </Row>
            )}
          </div>
        )}
        {moved && (
          <p className="mt-3 text-caption text-cf-warning-text" data-testid="pr-merge-dialog-moved">
            New commits since this opened ({short(moved.from)} → {short(moved.to)})
          </p>
        )}
        {state.line && (
          <p className={cn("mt-3 text-caption", state.warn && "text-cf-warning-text")} data-testid="pr-merge-dialog-reason">
            {state.line}
          </p>
        )}
        {refusal && (
          <p className="mt-3 text-caption text-cf-error-text" role="alert" data-testid="pr-merge-dialog-error">
            {refusal}
          </p>
        )}
        <div className="mt-4 flex justify-end gap-2">
          {state.offerRetry && (
            <Button variant="ghost" size="sm" onClick={onRetry} data-testid="pr-merge-dialog-retry">
              Try again
            </Button>
          )}
          {state.offerOpen && (
            <Button variant="ghost" size="sm" onClick={onOpenPullRequest} data-testid="pr-merge-dialog-open">
              Open pull request
            </Button>
          )}
          <Button
            ref={cancelRef}
            variant="ghost"
            size="sm"
            onClick={() => {
              onOpenChange(false);
            }}
            data-testid="pr-merge-dialog-cancel"
          >
            Cancel
          </Button>
          <Button
            ref={confirmRef}
            size="sm"
            disabled={state.confirm === null}
            aria-disabled={waiting || undefined}
            className={cn(successButton, "aria-disabled:opacity-50")}
            onKeyDown={(e: KeyboardEvent) => {
              // A key held down repeats: only its first press is an answer.
              if (e.repeat) e.preventDefault();
            }}
            onClick={() => {
              if (!waiting) onConfirm();
            }}
            data-confirm-answer
            data-testid="pr-merge-dialog-confirm"
          >
            {auto ? <Zap aria-hidden /> : <GitMerge aria-hidden />}
            {confirmLabel}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The window's merge dialog (stores/mergeDialog.ts), for the pull request it was opened for: it
 * watches that pull request's detail while it shows, so that it follows a push, a check or a
 * review as it comes (the daemon reads GitHub again every 15 s while GitHub is still working out
 * whether it can merge), and says what changed.
 */
export function MergeDialogHost() {
  const open = useMergeDialogStore((s) => s.open);
  const shown = useMergeDialogStore((s) => s.shown);
  const { remember, onCloseAutoFocus } = useKeyboardReturn();
  return open && <OpenMergeDialog key={open.seq} open={open} shown={shown} remember={remember} onCloseAutoFocus={onCloseAutoFocus} />;
}

function OpenMergeDialog({ open, shown, remember, onCloseAutoFocus }: { open: MergeDialogOpen; shown: boolean; remember: () => void; onCloseAutoFocus: (e: Event) => void }) {
  const { pr: ref } = open;
  const key = pullRequestKey(ref.slug, ref.number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const running = useMergeDialogStore((s) => mergeRunning(s, ref));
  const refusal = useMergeDialogStore((s) => s.refusal);
  const picked = useMergeMethodDefault(ref.slug);
  const [deleteBranch, setDeleteBranch] = useState(open.deleteBranch);
  // The head it opened at: the caller's, else the first that it reads.
  const [first, setFirst] = useState(open.head);
  const head = detail?.pullRequest.headSha ?? "";
  if (first === "" && head !== "") setFirst(head);
  const moved = first !== "" && head !== "" && head !== first ? { from: first, to: head } : null;

  const state = mergeDialogState(ref.number, detail ? { detail } : { detail: null, error: loadError });
  const methods = detail ? mergeMethodsOf(detail) : [];
  const method = open.method && methods.includes(open.method) ? open.method : defaultMergeMethod(methods, picked);
  const facts = mergeFacts(detail);
  const deletable = detail ? branchDelete(detail).deletable : false;
  const loaded = detail !== null;
  // Always a moment before a press counts: the Enter that picked the palette's row, held or
  // pressed twice, is not an answer. A push starts it again, and so does a change of what the
  // confirm does (a check passed and Merge when ready became a merge, or back).
  const armed = useArmed(true, `${String(loaded)}|${moved?.to ?? ""}|${state.confirm ?? ""}`);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);

  // The detail came after the dialog opened: the keyboard goes to the confirm, as it would have.
  useEffect(() => {
    if (!loaded) return;
    const at = document.activeElement;
    if (at === cancelRef.current || at === document.body) confirmRef.current?.focus({ preventScroll: true });
  }, [loaded]);
  // New commits since it opened: merging them takes a deliberate act, so the keyboard leaves the confirm.
  useEffect(() => {
    if (moved?.to) cancelRef.current?.focus({ preventScroll: true });
  }, [moved?.to]);
  // What the confirm does changed under the keyboard: it went off (merged elsewhere, blocked now),
  // or does another act (Merge when ready became a merge, which deletes the branch, or back).
  // Doing the new one takes a deliberate act, so the keyboard leaves it. Its first answer, once
  // the pull request is read, keeps it (the effect above).
  const does = state.confirm;
  const did = useRef(does);
  useEffect(() => {
    const before = did.current;
    did.current = does;
    if (before === does || (before === null && does !== null)) return;
    const at = document.activeElement;
    if (at === confirmRef.current || at === document.body) cancelRef.current?.focus({ preventScroll: true });
  }, [does]);

  // What the dialog says of its last try: a caller's ask that the user closes on it hears it.
  const shownRefusal = refusal && refusal.facts === facts ? refusal.message : null;
  return (
    <MergeDialog
      prRef={ref}
      open={shown}
      onOpenChange={(o) => {
        if (!o) closeMergeDialog(shownRefusal);
      }}
      detail={detail}
      state={state}
      methods={methods}
      method={method}
      onMethod={(m) => {
        setMergeDialogMethod(m);
        setMergeMethodDefault(ref.slug, m);
      }}
      deletable={deletable}
      deleteBranch={deleteBranch}
      onDeleteBranch={setDeleteBranch}
      moved={moved}
      refusal={shownRefusal}
      running={running}
      armed={armed}
      cancelRef={cancelRef}
      confirmRef={confirmRef}
      onOpenPullRequest={() => {
        closeMergeDialog(shownRefusal);
        openPullRequestInPanel(ref);
      }}
      onPickAnother={
        open.repick
          ? () => {
              closeMergeDialog(shownRefusal);
              pickToMerge();
            }
          : undefined
      }
      onRetry={() => {
        if (detail === null) pullRequestDetailResource.invalidate(key);
        else void runCommandForResult("pr.get", { repo: ref.slug, number: String(ref.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
      }}
      onOpenAutoFocus={(e) => {
        remember();
        // The keyboard starts on the confirm when it can merge, else on Cancel.
        e.preventDefault();
        (state.confirm !== null ? confirmRef : cancelRef).current?.focus({ preventScroll: true });
      }}
      onCloseAutoFocus={onCloseAutoFocus}
      onConfirm={() => {
        if (state.confirm === null) return;
        // Only a branch it offered to delete: a fork's is not the repository's to delete.
        void confirmMerge(method, deletable && deleteBranch, state.confirm === "auto", head, facts);
      }}
    />
  );
}
