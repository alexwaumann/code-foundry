import { useContext, useEffect, useId, useLayoutEffect, useState } from "react";
import type { MergeMethodView, PullRequestDetailView } from "@/api/gh";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogNotice } from "@/components/ui/dialog";
import { DialogRootContext } from "@/lib/dialogFrame";
import type { DialogRenderProps } from "@/lib/openDialog";
import { RadioGroup, RadioGroupChoice } from "@/components/ui/radio-group";
import { branchDelete, defaultMergeMethod, MERGE_BUSY_LABELS, MERGE_BUTTON_LABELS, MERGE_SHORT_LABELS, mergeDialogState, mergeFacts, mergeMethodsOf, mergeOutcome, type MergeDialogState } from "@/lib/pr/merge";
import { runCommandForResult } from "@/stores/commands";
import type { AskedAnswer } from "@/stores/askedOpenDialog";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import { setMergeMethodDefault, useMergeMethodDefault } from "@/stores/mergeDefaults";
import { confirmMerge, mergeRunning, showMerge, useMergeRunsStore } from "@/stores/mergeDialog";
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
  onCancel,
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
  onCancel: () => void;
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
        <DialogButton onClick={onCancel} data-testid="pr-merge-dialog-cancel">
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
  );
}

/** Whether tab is ref's own page: Open pull request would open what the user is looking at. */
function isPageOf(tab: TabEntry | null, ref: PrRef): boolean {
  if (tab?.kind !== PULL_REQUEST_KIND) return false;
  const shown = prRefOfTab(tab);
  return shown !== null && shown.number === ref.number && shown.slug.toLowerCase() === ref.slug.toLowerCase();
}

/** What the merge dialog is opened with. */
export interface MergeDialogProps {
  pr: PrRef;
  /**
   * The head commit the caller was shown; "" for none, when the dialog's first read gives it.
   * One that is not the pull request's head now is said at once, as a push while it is open is.
   */
  head: string;
  /** The method the caller chose: picked first. null: the repository's default (stores/mergeDefaults.ts). */
  method: MergeMethodView | null;
  /** Whether the Branch box starts checked: the caller's say, else yes. */
  deleteBranch: boolean;
  /** The caller's ask that waits for it (stores/askedOpenDialog.ts); null for none. */
  asked: AskedAnswer | null;
}

/** Each opening's own number: a merge that runs belongs to the opening that started it (stores/mergeDialog.ts). */
let openings = 0;

/**
 * The window's merge dialog (MergePullRequest, ./openMergeDialog.ts), for the pull request it was
 * opened for: it watches that pull
 * request's detail while it shows, so that it follows a push, a check or a review as it comes
 * (the daemon reads GitHub again every 15 s while GitHub is still working out whether it can
 * merge), and says what changed. It runs pr.merge itself, as the question pr.merge would ask, and
 * a refusal stays in it until the next try or until the pull request changes (mergeFacts): a
 * refresh that brings the same pull request leaves it. Closed while its merge runs, the merge runs
 * on (stores/mergeDialog.ts). A caller's ask hears the run's result, else the refusal it showed
 * (refused), else declined.
 */
export function OpenMergeDialog({ props: open, resolve, cancel }: DialogRenderProps<MergeDialogProps, void>) {
  const { pr: ref, asked } = open;
  const [opening] = useState(() => ++openings);
  const key = pullRequestKey(ref.slug, ref.number);
  const shown = useContext(DialogRootContext)?.open ?? false;
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const running = useMergeRunsStore((s) => mergeRunning(s, ref));
  const picked = useMergeMethodDefault(ref.slug);
  const [chosen, setChosen] = useState(open.method);
  const [deleteBranch, setDeleteBranch] = useState(open.deleteBranch);
  /** Its last try's refusal, and the facts of the pull request it was about (mergeFacts). */
  const [refusal, setRefusal] = useState<{ message: string; facts: string } | null>(null);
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
  const method = chosen && methods.includes(chosen) ? chosen : defaultMergeMethod(methods, picked);
  const facts = mergeFacts(detail);
  const deletable = detail ? branchDelete(detail).deletable : false;
  const loaded = detail !== null;
  // A push starts the guard's wait again, and so does a change of what the main button does (a
  // check passed and Merge when ready became a merge, or back): a click meant for the button as
  // it was does not do the new thing.
  const guardKey = `${String(loaded)}|${moved?.to ?? ""}|${state.confirm ?? ""}`;

  // What it says of its last try: a caller's ask that the user closes it on hears it.
  const shownRefusal = refusal && refusal.facts === facts ? refusal.message : null;
  useLayoutEffect(() => {
    asked?.showing(shownRefusal);
  }, [asked, shownRefusal]);
  // While it shows, the outcome of a run for its pull request lands here, its own or an earlier opening's.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    return showMerge({
      key,
      opening,
      merged: (overtaken) => {
        if (overtaken !== null) asked?.unavailable(overtaken);
        resolve();
      },
      refused: (message, about) => {
        setRefusal(message === null ? null : { message, facts: about });
      },
    });
  }, [shown, key, opening, asked, resolve]);
  return (
    <MergeDialog
      prRef={ref}
      onCancel={cancel}
      detail={detail}
      state={state}
      methods={methods}
      method={method}
      onMethod={(m) => {
        setChosen(m);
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
        cancel();
        openPullRequestInPanel(ref);
      }}
      onRetry={() => {
        if (detail === null) pullRequestDetailResource.invalidate(key);
        else void runCommandForResult("pr.get", { repo: ref.slug, number: String(ref.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
      }}
      onConfirm={() => {
        if (state.confirm === null || running !== null) return;
        setRefusal(null);
        // Only a branch it offered to delete: a fork's is not the repository's to delete.
        void confirmMerge({ opening, pr: ref, asked }, method, deletable && deleteBranch, state.confirm === "auto", head, facts);
      }}
    />
  );
}
