import { useEffect, useId, useState } from "react";
import type { MergeMethodView, PullRequestDetailView } from "@/api/gh";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogBody, DialogButton, DialogButtons, DialogContent, DialogNotice } from "@/components/ui/dialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { branchDelete, defaultMergeMethod, MERGE_BUSY_LABELS, MERGE_BUTTON_LABELS, MERGE_SHORT_LABELS, mergeDialogState, mergeFacts, mergeMethodsOf, mergeOutcome, type MergeDialogState } from "@/lib/pr/merge";
import { runCommandForResult } from "@/stores/commands";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import { setMergeMethodDefault, useMergeMethodDefault } from "@/stores/mergeDefaults";
import { closeMergeDialog, confirmMerge, mergeRunning, setMergeDialogMethod, useMergeDialogStore, type MergeDialogOpen } from "@/stores/mergeDialog";
import { useLayoutStore, type TabEntry } from "@/stores/layout";
import { openPullRequestInPanel } from "@/stores/prPanel";
import { focusedTab } from "@/stores/selectionBridge";
import { PULL_REQUEST_KIND, prRefOfTab, type PrRef } from "@/surfaces/pullrequestTarget";
import { PrDialogHeading } from "./PrDialogHeading";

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
 * (`asked`), in the dialog frame: "Merge pull request" over owner/repo #number and the pull
 * request's title (PrDialogHeading). Its rows say where it merges (and what the method does to
 * the commits), from which branch, how (the methods the repository allows; a pick there is the
 * repository's default at once), and whether origin's branch goes (only when it can, and not for
 * Merge when ready: GitHub's auto-merge deletes none). `state` (lib/pr/merge.ts mergeDialogState)
 * is why it cannot merge now and what it offers instead, or what is worth knowing: said above the
 * buttons, in the warning colour when it keeps the merge back, and the main button is off or
 * becomes Merge when ready. `moved` says the head moved since it opened. A refusal is said there
 * in the error colour. ⌘Enter or a click on the main button merges; it is guarded, and a push or a
 * change of what it does (`guardKey`) starts the guard's wait again.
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
  guardKey,
  onOpenPullRequest,
  onRetry,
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
  /** What the main button does: a new value starts the guard's wait again. */
  guardKey: string;
  onOpenPullRequest: () => void;
  onRetry: () => void;
  onConfirm: () => void;
}) {
  const pr = detail?.pullRequest;
  const deleteId = useId();
  const auto = state.confirm === "auto";
  const confirmLabel = running === "auto" ? "Turning on auto-merge…" : running === "merge" ? MERGE_BUSY_LABELS[method] : auto ? "Merge when ready" : MERGE_BUTTON_LABELS[method];
  const offers = state.offerRetry || state.offerOpen;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent guarded guardKey={guardKey} data-testid="pr-merge-dialog">
        <PrDialogHeading heading="Merge pull request" slug={prRef.slug} number={prRef.number} prTitle={pr?.title ?? ""} testId="pr-merge-dialog" />
        {detail && pr && (
          <DialogBody>
            <div className="divide-y divide-cf-border rounded-lg border border-cf-border" data-testid="pr-merge-dialog-summary">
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
          </DialogBody>
        )}
        {moved && (
          <DialogNotice data-testid="pr-merge-dialog-moved">
            New commits since this opened ({short(moved.from)} → {short(moved.to)})
          </DialogNotice>
        )}
        {state.line &&
          (state.warn ? (
            <DialogNotice data-testid="pr-merge-dialog-reason">{state.line}</DialogNotice>
          ) : (
            <p className="mt-4 text-caption break-words" data-testid="pr-merge-dialog-reason">
              {state.line}
            </p>
          ))}
        {refusal && (
          <DialogNotice tone="error" data-testid="pr-merge-dialog-error">
            {refusal}
          </DialogNotice>
        )}
        <DialogButtons
          start={
            offers && (
              <>
                {state.offerRetry && (
                  <DialogButton onClick={onRetry} data-testid="pr-merge-dialog-retry">
                    Try again
                  </DialogButton>
                )}
                {state.offerOpen && (
                  <DialogButton onClick={onOpenPullRequest} data-testid="pr-merge-dialog-open">
                    Open pull request
                  </DialogButton>
                )}
              </>
            )
          }
        >
          <DialogButton
            onClick={() => {
              onOpenChange(false);
            }}
            data-testid="pr-merge-dialog-cancel"
          >
            Cancel
          </DialogButton>
          <DialogButton
            main
            disabled={state.confirm === null && running === null}
            pending={running !== null}
            onClick={() => {
              onConfirm();
            }}
            data-testid="pr-merge-dialog-confirm"
          >
            {confirmLabel}
          </DialogButton>
        </DialogButtons>
      </DialogContent>
    </Dialog>
  );
}

/** Whether tab is ref's own page: Open pull request would open what the user is looking at. */
function isPageOf(tab: TabEntry | null, ref: PrRef): boolean {
  if (tab?.kind !== PULL_REQUEST_KIND) return false;
  const shown = prRefOfTab(tab);
  return shown !== null && shown.number === ref.number && shown.slug.toLowerCase() === ref.slug.toLowerCase();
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
  return open && <OpenMergeDialog key={open.seq} open={open} shown={shown} />;
}

function OpenMergeDialog({ open, shown }: { open: MergeDialogOpen; shown: boolean }) {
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

  const onItsPage = useLayoutStore((s) => isPageOf(focusedTab(s), ref));
  const said = mergeDialogState(ref.number, detail ? { detail } : { detail: null, error: loadError });
  // Its page in front already: no button to open it.
  const state = onItsPage && said.offerOpen ? { ...said, offerOpen: false } : said;
  const methods = detail ? mergeMethodsOf(detail) : [];
  const method = open.method && methods.includes(open.method) ? open.method : defaultMergeMethod(methods, picked);
  const facts = mergeFacts(detail);
  const deletable = detail ? branchDelete(detail).deletable : false;
  const loaded = detail !== null;
  // A push starts the guard's wait again, and so does a change of what the main button does (a
  // check passed and Merge when ready became a merge, or back): a click meant for the button as
  // it was does not do the new thing.
  const guardKey = `${String(loaded)}|${moved?.to ?? ""}|${state.confirm ?? ""}`;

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
      guardKey={guardKey}
      onOpenPullRequest={() => {
        closeMergeDialog(shownRefusal);
        openPullRequestInPanel(ref);
      }}
      onRetry={() => {
        if (detail === null) pullRequestDetailResource.invalidate(key);
        else void runCommandForResult("pr.get", { repo: ref.slug, number: String(ref.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
      }}
      onConfirm={() => {
        if (state.confirm === null) return;
        // Only a branch it offered to delete: a fork's is not the repository's to delete.
        void confirmMerge(method, deletable && deleteBranch, state.confirm === "auto", head, facts);
      }}
    />
  );
}
