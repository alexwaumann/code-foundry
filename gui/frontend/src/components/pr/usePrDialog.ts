import { useContext, useEffect, useLayoutEffect, useState } from "react";
import type { PullRequestDetailView } from "@/api/gh";
import { DialogRootContext } from "@/lib/dialogFrame";
import type { AskedAnswer } from "@/stores/askedOpenDialog";
import { runCommandForResult } from "@/stores/commands";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import type { PrDialogOpening, PrDialogShowing } from "@/stores/prDialogRuns";
import type { PrRef } from "@/surfaces/pullrequestTarget";

let openings = 0;

/** The pull request read again from GitHub: the watch brings what it finds. */
function readFresh(slug: string, number: number): void {
  void runCommandForResult("pr.get", { repo: slug, number: String(number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
}

/**
 * One opening of a pull request's dialog whose confirm starts a run (stores/prDialogRuns.ts: the
 * merge, review and comment dialogs).
 *
 * The pull request is watched while the dialog shows, so that it follows a push, a check or a
 * review as it comes; Try again reads it: the detail when it has not been read, else a fresh read
 * from GitHub.
 *
 * Its last try's refusal shows while the pull request is as it was then (`factsOf`) and the user
 * has not changed what it sends (`clearRefusal`): a refresh that brings the same pull request
 * leaves it. One that says that the pull request changed since it was shown (the daemon's code
 * changed) has the dialog read it again from GitHub at once, and stays beside what that read
 * shows, such as new commits, until the next try or edit: it says why nothing was done. While the dialog shows, the outcome of a run for its pull
 * request lands here, its own or an earlier opening's: done, it resolves, and a caller that an
 * earlier try served hears why (AskedAnswer.gone); refused, the refusal shows. A caller's ask that the
 * user closes it on hears the refusal it shows (refused). `from` is what its confirm runs as.
 */
export function usePrDialog(show: (showing: PrDialogShowing) => () => void, pr: PrRef, asked: AskedAnswer | null, factsOf: (detail: PullRequestDetailView | null) => string, resolve: () => void) {
  const [opening] = useState(() => ++openings);
  const shown = useContext(DialogRootContext)?.open ?? false;
  const { slug, number } = pr;
  const key = pullRequestKey(slug, number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const facts = factsOf(detail);
  const [refused, setRefused] = useState<{ message: string; facts: string; changed: boolean } | null>(null);
  const refusal = refused && (refused.changed || refused.facts === facts) ? refused.message : null;
  // On top of runAsked's: a refusal here can come from an earlier opening's run, and goes once the
  // pull request changes. After every render, so that it wins over what runAsked set at the run's
  // end when the pull request changed meanwhile and no refusal shows.
  useLayoutEffect(() => {
    asked?.showing(refusal);
  });
  useLayoutEffect(() => {
    if (!shown) return undefined;
    return show({
      key,
      opening,
      landed: (overtaken) => {
        if (overtaken !== null) asked?.gone(overtaken);
        resolve();
      },
      refused: (message, about, changed) => {
        setRefused(message === null ? null : { message, facts: about, changed });
        if (changed) readFresh(slug, number);
      },
    });
  }, [show, shown, key, opening, asked, resolve, slug, number]);
  const from: PrDialogOpening = { opening, pr, asked };
  return {
    detail,
    loadError,
    facts,
    refusal,
    from,
    retry: () => {
      if (detail === null) pullRequestDetailResource.invalidate(key);
      else readFresh(pr.slug, pr.number);
    },
    /**
     * A new try starts, or the user changes what it sends (the text, the verdict, the method): the
     * last try's refusal is stale, so its line goes, and a close no longer answers with it.
     */
    clearRefusal: () => {
      setRefused(null);
    },
  };
}
