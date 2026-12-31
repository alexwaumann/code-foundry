import { expect, it } from "bun:test";
import type { PullRequestDetail, PullRequestNeed, PullRequestReviewer } from "@cf/view";
import { askEnded, ended, handedComment, handedReview, reviewAccess } from "../src/feedback";

/** needs is what the app says the pull request needs of the user, here that it asks for their review. */
function detail(reviewer: Partial<PullRequestReviewer>, writer = false, closed = false, needs: PullRequestNeed[] = [{ kind: "review", reason: "requested" }]) {
  return {
    viewer: { canUpdate: writer, canClose: writer, canReopen: false },
    pullRequest: { author: { login: "Aria" }, draft: true, state: closed ? "closed" : "open", needs },
    reviewers: { items: [{ kind: "user", login: "Morgan", requested: true, stale: false, ...reviewer }], more: false },
  } as PullRequestDetail;
}

it("offers reviews to those the app says are asked on open drafts and reserves requests for writers", () => {
  const reader = reviewAccess(detail({}), "MORGAN");
  expect(reader.review).toBe(true);
  expect(reader.request).toBe(false);
  expect(reviewAccess(detail({ kind: "team" }, false, false, [{ kind: "review", reason: "team" }]), "Morgan").review).toBe(true);
  expect(reviewAccess(detail({}, false, false, []), "Morgan").review).toBe(false);
  expect(reviewAccess(detail({}, false, false, [{ kind: "review", reason: "new-commits" }]), "Morgan")).toMatchObject({ review: false, again: "new-commits" });
  expect(reviewAccess(detail({}, true), "Sam").request).toBe(true);
  expect(reviewAccess(detail({}, true, true), "Morgan")).toMatchObject({ review: false, request: false });
});

it("knows the user's own review and pull request, whatever the case of the login", () => {
  const d = detail({ state: "changes-requested" }, true);
  expect(reviewAccess(d, "morgan")).toMatchObject({ mine: "request-changes", own: false });
  expect(reviewAccess(d, "ARIA")).toMatchObject({ mine: null, own: true });
  expect(reviewAccess(detail({ state: "dismissed" }), "morgan").mine).toBeNull();
});

it("takes a closed dialog as an answer and not as an error; with ask, also a wait that ended while the app's dialog goes on", () => {
  const answer = (code: "declined" | "cancelled" | "unavailable" | "timeout" | "running") => ({ ok: false, code, error: "" }) as const;
  expect(ended(answer("declined"))).toBe(true);
  expect(ended(answer("cancelled"))).toBe(true);
  expect(ended(answer("unavailable"))).toBe(false);
  expect(ended(answer("timeout"))).toBe(false);
  expect(ended({ ok: true, data: null })).toBe(false);
  for (const code of ["declined", "cancelled", "timeout", "running"] as const) expect(askEnded(answer(code))).toBe(true);
  expect(askEnded(answer("unavailable"))).toBe(false);
  expect(askEnded({ ok: true, data: null })).toBe(false);
});

it("hands the app's review dialog a review that an earlier version kept, with text, and its verdict when it is one", () => {
  expect(handedReview({ body: "Rename it", verdict: "request-changes", head: "a", login: "me" })).toEqual({ body: "Rename it", verdict: "request-changes" });
  expect(handedReview({ body: "Rename it", verdict: "toString" })).toEqual({ body: "Rename it" });
  for (const none of [null, "text", { body: " \n" }, { verdict: "approve" }, { body: 7 }]) expect(handedReview(none)).toEqual({});
});

it("hands the app's comment dialog the text of a comment that the page kept itself, whoever wrote it", () => {
  expect(handedComment({ body: "Looks good", login: "someone" })).toEqual({ body: "Looks good" });
  for (const none of [null, "text", { body: " \n" }, { login: "me" }, { body: 7 }]) expect(handedComment(none)).toEqual({});
});
