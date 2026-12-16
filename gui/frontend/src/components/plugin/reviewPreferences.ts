import { useRef } from "react";
import type { ReviewerCandidate } from "@/pagelib/operations";
import type { PluginPage } from "@/api/plugin";
import { useMergeMethodDefault, setMergeMethodDefault } from "@/stores/mergeDefaults";
import { useRecentReviewers, addRecentReviewer, removeRecentReviewer } from "@/stores/reviewerRecents";

// Only daemon-supplied PR scope can name a repository. An executable's
// model, a dashboard and a captured document cannot select a history.
function reviewScope(page: PluginPage, capture: boolean) {
  const { model, bundle } = page;
  if (capture || !page.preferencesId || page.packaged || !bundle?.reads?.includes("pr.detail") ||
      !model || typeof model !== "object" || !("repo" in model) || typeof model.repo !== "string" ||
      !("number" in model) || typeof model.number !== "number" || !Number.isSafeInteger(model.number) || model.number < 1) return;
  return {
    repo: model.repo, number: model.number,
    reviewers: bundle.reads.includes("pr.reviewers") && bundle.commands?.includes("pr.review.request"),
    merge: bundle.commands?.some(c => c === "pr.merge" || c === "pr.auto-merge"),
  };
}

export function useReviewPreferences(page: PluginPage, capture: boolean) {
  const scope = reviewScope(page, capture);
  const recentReviewers = useRecentReviewers(scope?.reviewers ? scope.repo : "");
  const method = useMergeMethodDefault(scope?.merge ? scope.repo : "");
  // Trust names and avatars only from the last successful host search,
  // never from the page. Keep this one list local to the document.
  const candidates = useRef<ReviewerCandidate[]>([]);
  function searched(args: object, data: unknown) {
    if (!scope?.reviewers || !("repo" in args) || typeof args.repo !== "string" ||
      args.repo.toLowerCase() !== scope.repo.toLowerCase() || !("number" in args) || args.number !== scope.number) return;
    if (data && typeof data === "object" && "candidates" in data && Array.isArray(data.candidates)) {
      // A page that selected other fields has nobody here that could be found again.
      candidates.current = (data.candidates as Partial<ReviewerCandidate>[]).filter((r) => r.login && r.kind) as ReviewerCandidate[];
    }
  }
  function change(msg: Record<string, unknown>) {
    const { login, kind, method } = msg;
    if (scope?.merge && msg.action === "method" && (method === "merge" || method === "squash" || method === "rebase")) {
      setMergeMethodDefault(scope.repo, method);
    } else if (scope?.reviewers && msg.action === "forget" && typeof login === "string" && (kind === "user" || kind === "team")) {
      removeRecentReviewer(scope.repo, login, kind);
    }
  }
  // Called only after the daemon accepted the exact request. No page
  // message can insert an arbitrary person into another provider's list.
  function requested(args: object) {
    if (!scope?.reviewers || !("repo" in args) || typeof args.repo !== "string" ||
      args.repo.toLowerCase() !== scope.repo.toLowerCase() || !("number" in args) || args.number !== scope.number ||
      ("requested" in args && args.requested !== true) || !("login" in args) || typeof args.login !== "string") return;
    const login = args.login.trim();
    const kind = "kind" in args ? args.kind : "user";
    if (kind !== "user" && kind !== "team") return;
    const candidate = candidates.current.find(r => r.login.toLowerCase() === login.toLowerCase() &&
      r.kind === (kind === "team" ? "REVIEWER_KIND_TEAM" : "REVIEWER_KIND_USER"));
    const known = recentReviewers.find(r => r.kind === kind && r.login.toLowerCase() === login.toLowerCase());
    addRecentReviewer(scope.repo, { login, kind,
      name: candidate?.name || known?.name || "", avatarUrl: candidate?.avatarUrl || known?.avatarUrl || "" });
  }
  return {
    controls: {
      ...(scope?.reviewers && { recentReviewers }),
      ...(scope?.merge && { mergeMethod: method ?? null }),
    }, change, requested, searched,
  };
}
