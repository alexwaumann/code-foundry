import { useContext, useEffect, useLayoutEffect, useState } from "react";
import type { PullRequestDetailView } from "@/api/gh";
import { DialogRootContext } from "@/lib/dialogFrame";
import type { AskedAnswer } from "@/stores/askedOpenDialog";
import { runCommandForResult } from "@/stores/commands";
import { pullRequestDetailResource, pullRequestKey, usePullRequestDetail } from "@/stores/gh";
import type { PrDialogOpening, PrDialogShowing } from "@/stores/prDialogRuns";
import type { PrRef } from "@/surfaces/pullrequestTarget";

let openings = 0;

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
 * leaves it. While the dialog shows, the outcome of a run for its pull
 * request lands here, its own or an earlier opening's: done, it resolves, and a caller that an
 * earlier try served hears why (unavailable); refused, the refusal shows. A caller's ask that the
 * user closes it on hears the refusal it shows (refused). `from` is what its confirm runs as.
 */
export function usePrDialog(show: (showing: PrDialogShowing) => () => void, pr: PrRef, asked: AskedAnswer | null, factsOf: (detail: PullRequestDetailView | null) => string, resolve: () => void) {
  const [opening] = useState(() => ++openings);
  const shown = useContext(DialogRootContext)?.open ?? false;
  const key = pullRequestKey(pr.slug, pr.number);
  useEffect(() => (shown ? pullRequestDetailResource.watch(key) : undefined), [key, shown]);
  const detail = usePullRequestDetail(key);
  const loadError = pullRequestDetailResource.store((s) => s.entries[key]?.error ?? null);
  const facts = factsOf(detail);
  const [refused, setRefused] = useState<{ message: string; facts: string } | null>(null);
  const refusal = refused && refused.facts === facts ? refused.message : null;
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
        if (overtaken !== null) asked?.unavailable(overtaken);
        resolve();
      },
      refused: (message, about) => {
        setRefused(message === null ? null : { message, facts: about });
      },
    });
  }, [show, shown, key, opening, asked, resolve]);
  const from: PrDialogOpening = { opening, pr, asked };
  return {
    detail,
    loadError,
    facts,
    refusal,
    from,
    retry: () => {
      if (detail === null) pullRequestDetailResource.invalidate(key);
      else void runCommandForResult("pr.get", { repo: pr.slug, number: String(pr.number), fresh: "true", select: "pullRequest.number" }, { quiet: true, expected: () => true });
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
