import { useContext, useEffect, useId, useLayoutEffect, useState } from "react";
import { Check, SearchIcon, Users } from "lucide-react";
import { listReviewerCandidates, type PullRequestDetailView, type ReviewerCandidateView } from "@/api/gh";
import { errorMessage } from "@/api/stream";
import { DialogBody, DialogButton, DialogButtons, DialogContent, DialogNotice } from "@/components/ui/dialog";
import { DialogRootContext } from "@/lib/dialogFrame";
import { stepKey } from "@/lib/gotoList";
import { imeKeyDown } from "@/lib/ime";
import { requestLabel, reviewerInitials, reviewerKey, reviewerKeys, reviewerPick, reviewerQuery, type Reviewer, type ReviewerGroup, type ReviewerRow } from "@/lib/pr/reviewerPick";
import type { DialogRenderProps } from "@/lib/openDialog";
import { useListSelection } from "@/lib/useListSelection";
import { cn } from "@/lib/utils";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import type { AskedAnswer } from "@/stores/askedOpenDialog";
import { confirmRequestReview, reviewerLogins, showRequestReview } from "@/stores/requestReviewDialog";
import { useRecentReviewers } from "@/stores/reviewerRecents";
import type { PrRef } from "@/surfaces/pullrequestTarget";
import { PrDialogHeading } from "./PrDialogHeading";

/** A search waits this long after the last key (ms), so that GitHub is asked once per word typed. */
const SEARCH_DELAY_MS = 250;

/** GitHub's people for `query` (reviewerQuery), asked SEARCH_DELAY_MS after it settles; "" asks at once, for the pending requests. */
function useReviewerSearch(pr: PrRef, query: string, enabled: boolean): { query: string; candidates: readonly ReviewerCandidateView[]; error: string } | null {
  const [found, setFound] = useState<{ query: string; candidates: readonly ReviewerCandidateView[]; error: string } | null>(null);
  const { slug, number } = pr;
  useEffect(() => {
    if (!enabled) return;
    const ac = new AbortController();
    const timer = setTimeout(
      () => {
        listReviewerCandidates(slug, number, query, ac.signal).then(
          (r) => {
            if (!ac.signal.aborted) setFound({ query, candidates: r.candidates, error: "" });
          },
          (err: unknown) => {
            if (!ac.signal.aborted) setFound({ query, candidates: [], error: errorMessage(err) });
          },
        );
      },
      query === "" ? 0 : SEARCH_DELAY_MS,
    );
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [slug, number, query, enabled]);
  return found;
}

/** A person's picture stand-in: their initials in a circle, or the people mark for a team. */
function Face({ person }: { person: Reviewer }) {
  return (
    <span className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-cf-accent/15 text-caption font-semibold text-cf-accent" aria-hidden>
      {person.kind === "team" ? <Users className="size-3.5" /> : reviewerInitials(person)}
    </span>
  );
}

function PersonRow({ row, id, highlighted, onHover, onPick }: { row: ReviewerRow; id: string; highlighted: boolean; onHover: () => void; onPick: () => void }) {
  const { person } = row;
  const label = person.kind === "team" ? person.login : person.name || person.login;
  const second = person.kind === "team" ? "team" : person.name ? person.login : "";
  return (
    <div
      id={id}
      role="option"
      aria-selected={row.picked}
      aria-disabled={row.asked || undefined}
      data-key={row.key}
      data-highlighted={highlighted || undefined}
      data-testid="request-review-row"
      className={cn("flex min-w-0 cursor-default items-center gap-2.5 border-t border-cf-border px-3 py-2", highlighted && "bg-cf-control-hover", row.asked && "text-cf-text-muted")}
      onPointerMove={highlighted ? undefined : onHover}
      onMouseDown={(e) => {
        // The keyboard stays in the field.
        e.preventDefault();
      }}
      onClick={onPick}
    >
      <Face person={person} />
      <span className={cn("min-w-0 truncate text-label", row.asked ? "text-cf-text-muted" : "text-cf-text")}>
        {label}
        {second && <span className="text-cf-text-muted"> {second}</span>}
      </span>
      {row.picked && <Check className="ml-auto size-4 shrink-0 text-cf-accent" aria-hidden data-testid="request-review-picked" />}
      {row.asked && <span className="ml-auto shrink-0 text-caption text-cf-text-muted">Already asked</span>}
    </div>
  );
}

/** Why nobody can be asked here now; "" when somebody can. */
function cannotAsk(detail: PullRequestDetailView | null): string {
  if (detail === null) return "";
  const { state } = detail.pullRequest;
  if (state === "merged") return "It is merged: only an open pull request takes review requests.";
  if (state === "closed") return "It is closed: only an open pull request takes review requests.";
  if (!detail.viewerCanUpdate) return "Asking for reviews needs write access to the repository.";
  return "";
}

/**
 * The app's Request a Review dialog, in the dialog frame: "Request a review" over owner/repo
 * #number and the pull request's title (PrDialogHeading); a field to find people by name or login
 * (a team as org/team), and one box with the picked first, then the suggestions or the matches
 * (lib/pr/reviewerPick.ts). ↑ ↓ move the highlight, which a new query puts on its first match;
 * Enter or a click picks the highlighted person or takes them off; ⌘Enter or a click on the main button asks everyone picked. Somebody asked
 * already is listed, quiet, and cannot be picked.
 */
export function RequestReviewDialog({
  prRef,
  onCancel,
  detail,
  groups,
  searching,
  empty,
  searchError,
  query,
  onQuery,
  picked,
  running,
  refusal,
  onPick,
  guarded = false,
  onConfirm,
}: {
  prRef: PrRef;
  /** Cancel (Escape and a click outside are the dialog's own). */
  onCancel: () => void;
  detail: PullRequestDetailView | null;
  groups: readonly ReviewerGroup[];
  searching: boolean;
  empty: string;
  searchError: string;
  query: string;
  onQuery: (q: string) => void;
  picked: number;
  running: boolean;
  refusal: string | null;
  onPick: (row: ReviewerRow) => void;
  /** A caller's ask, with somebody picked already: the main button waits a moment, as the frame guards what something else asked. */
  guarded?: boolean;
  onConfirm: () => void;
}) {
  const listId = useId();
  const optionId = (key: string) => `${listId}-${key}`;
  const keys = reviewerKeys(groups);
  // The first that can be picked, so that a name typed and Enter picks its first match; none
  // until GitHub's matches are in, so that Enter meanwhile takes nobody off.
  const first = groups.flatMap((g) => g.rows).find((r) => !r.picked && !r.asked)?.key ?? "";
  // The highlight: the user's row while it is listed and nothing else is typed, else the first.
  const [selected, setSelected] = useListSelection<string>(query, (cur, sameQuery) => (sameQuery && keys.includes(cur) ? cur : first), first);
  useEffect(() => {
    if (selected !== "") document.getElementById(optionId(selected))?.scrollIntoView({ block: "nearest" });
    // oxlint-disable-next-line react/exhaustive-deps -- optionId follows listId, which never changes.
  }, [selected]);
  const why = cannotAsk(detail);
  const rowOf = (key: string) => groups.flatMap((g) => g.rows).find((r) => r.key === key);
  /** Picks row, or takes it off; the highlight goes to the row after it in its group, which takes its place. */
  const pick = (row: ReviewerRow) => {
    if (row.asked || running || why !== "") return;
    const group = groups.find((g) => g.rows.includes(row))?.rows ?? [];
    const at = group.indexOf(row);
    const next = group[at + 1] ?? group[at - 1];
    onPick(row);
    if (next) setSelected(next.key);
  };
  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (imeKeyDown(e.nativeEvent)) return;
    const down = e.key === "ArrowDown" || (e.ctrlKey && e.key === "n");
    if (down || e.key === "ArrowUp" || (e.ctrlKey && e.key === "p")) {
      e.preventDefault();
      setSelected(stepKey(keys, selected, down ? 1 : -1));
      return;
    }
    // Plain Enter takes the highlighted row; ⌘Enter is the frame's, which asks everyone picked.
    if (e.key === "Enter" && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey) {
      e.preventDefault();
      const row = rowOf(selected);
      if (row) pick(row);
    }
  };
  const status = searchError || (keys.length === 0 ? (searching ? "Finding people…" : empty) : "");
  return (
    <DialogContent width="md" guarded={guarded} data-testid="request-review-dialog">
      <PrDialogHeading heading="Request a review" slug={prRef.slug} number={prRef.number} prTitle={detail?.pullRequest.title ?? ""} testId="request-review-dialog" />
      <DialogBody className="flex flex-col gap-3">
        <div className="flex h-9 items-center gap-2 rounded-md border border-cf-input px-2.5 focus-within:border-cf-focus">
          <SearchIcon className="size-4 shrink-0 text-cf-text-muted" aria-hidden />
          <input
            value={query}
            onChange={(e) => {
              onQuery(e.target.value);
            }}
            onKeyDown={onKeyDown}
            disabled={why !== ""}
            placeholder="Name, login, or org/team"
            aria-label="Find reviewers"
            role="combobox"
            aria-expanded
            aria-controls={listId}
            aria-activedescendant={keys.includes(selected) ? optionId(selected) : undefined}
            spellCheck={false}
            autoComplete="off"
            className="h-8 min-w-0 flex-1 bg-transparent text-body outline-hidden placeholder:text-cf-placeholder"
            data-testid="request-review-input"
          />
        </div>
        {(keys.length > 0 || status !== "") && (
          <div id={listId} role="listbox" aria-multiselectable aria-label="Reviewers" className="max-h-[min(320px,50vh)] overflow-y-auto rounded-lg border border-cf-border" data-testid="request-review-list">
            {groups.map((g) => (
              <div key={g.title} role="group" aria-label={g.title}>
                <div role="presentation" className="px-3 pt-2 pb-1 text-caption text-cf-text-muted" data-testid="request-review-group">
                  {g.title}
                </div>
                {g.rows.map((row) => (
                  <PersonRow
                    key={row.key}
                    row={row}
                    id={optionId(row.key)}
                    highlighted={row.key === selected}
                    onHover={() => {
                      setSelected(row.key);
                    }}
                    onPick={() => {
                      pick(row);
                    }}
                  />
                ))}
              </div>
            ))}
            {status !== "" && (
              <p role="status" className={cn("px-3 py-2.5 text-body-sm", searchError ? "text-cf-error" : "text-cf-text-muted", keys.length > 0 && "border-t border-cf-border")} data-testid="request-review-status">
                {status}
              </p>
            )}
          </div>
        )}
      </DialogBody>
      {why !== "" && <DialogNotice data-testid="request-review-dialog-reason">{why}</DialogNotice>}
      {refusal && (
        <DialogNotice tone="error" data-testid="request-review-dialog-error">
          {refusal}
        </DialogNotice>
      )}
      <DialogButtons>
        <DialogButton onClick={onCancel} data-testid="request-review-dialog-cancel">
          Cancel
        </DialogButton>
        <DialogButton
          main
          disabled={picked === 0 || running || why !== ""}
          onClick={() => {
            onConfirm();
          }}
          data-testid="request-review-dialog-confirm"
        >
          {running ? "Requesting…" : requestLabel(picked)}
        </DialogButton>
      </DialogButtons>
    </DialogContent>
  );
}

/** What the Request a Review dialog is opened with (./openRequestReview.ts). */
export interface RequestReviewProps {
  pr: PrRef;
  /** Somebody the caller picked already. */
  picked: readonly Reviewer[];
  /** The caller's ask that waits for it; null for none. */
  asked: AskedAnswer | null;
}

let openings = 0;

/**
 * The window's Request a Review dialog (RequestReview, ./openRequestReview.ts), for the pull
 * request it was opened for: it watches that pull request's detail while it shows, so that a
 * request that lands (from here or elsewhere) is marked as asked. Who is picked, who this opening
 * asked and its last refusal are its own; the requests its main button sends go on when it closes
 * (stores/requestReviewDialog.ts).
 */
export function OpenRequestReviewDialog({ props: open, resolve, cancel }: DialogRenderProps<RequestReviewProps, void>) {
  const { pr: ref, asked } = open;
  const [opening] = useState(() => ++openings);
  const shown = useContext(DialogRootContext)?.open ?? false;
  const key = pullRequestKey(ref.slug, ref.number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  /** Who the user picked and is not asked yet, in the order picked. */
  const [picked, setPicked] = useState(open.picked);
  /** Who this opening asked: its caller hears them. */
  const [done, setDone] = useState<readonly Reviewer[]>([]);
  const [running, setRunning] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  // What a close answers the caller with: who it asked, else the refusal it shows.
  useLayoutEffect(() => {
    asked?.showing(refusal);
    asked?.did(done.length > 0 ? reviewerLogins(done) : null);
  }, [asked, refusal, done]);
  // While it shows, what its requests do lands here.
  useLayoutEffect(() => {
    if (!shown) return undefined;
    return showRequestReview({
      opening,
      asked: (person) => {
        const k = reviewerKey(person);
        setPicked((now) => now.filter((p) => reviewerKey(p) !== k));
        setDone((now) => [...now, person]);
      },
      ended: (why) => {
        setRunning(false);
        setRefusal(why);
        if (why === null) resolve();
      },
    });
  }, [shown, opening, resolve]);
  const recents = useRecentReviewers(ref.slug);
  const [query, setQuery] = useState("");
  const search = reviewerQuery(query);
  const writable = detail !== null && cannotAsk(detail) === "";
  const found = useReviewerSearch(ref, search, shown && writable);
  const { groups, searching, empty } = reviewerPick({
    repo: ref.slug,
    author: detail?.pullRequest.author ?? "",
    query,
    picked,
    reviewers: detail?.reviewers ?? [],
    recents,
    found,
  });
  return (
    <RequestReviewDialog
      prRef={ref}
      onCancel={cancel}
      detail={detail}
      groups={groups}
      searching={searching}
      empty={empty}
      searchError={found?.query === search ? found.error : ""}
      query={query}
      onQuery={setQuery}
      picked={picked.length}
      running={running}
      refusal={refusal}
      onPick={(row) => {
        // Nothing while the requests are sent.
        if (running) return;
        const k = reviewerKey(row.person);
        setPicked((now) => (now.some((p) => reviewerKey(p) === k) ? now.filter((p) => reviewerKey(p) !== k) : [...now, row.person]));
        // Who it asks changed: the last try's refusal is stale, and a close no longer answers with it.
        setRefusal(null);
      }}
      guarded={asked !== null}
      onConfirm={() => {
        if (running || picked.length === 0) return;
        setRunning(true);
        setRefusal(null);
        void confirmRequestReview({ opening, pr: ref, asked, done }, picked);
      }}
    />
  );
}
