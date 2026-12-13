import { expect, it } from "bun:test";
import type { PullRequestDetail, PullRequestReviewer, ReviewerCandidate } from "@cf/view";
import { bodyStatus, rememberReviewer, reviewAccess, reviewerKey, reviewers, teamLogin, type Reviewer } from "../src/feedback";

function detail(reviewer: Partial<PullRequestReviewer>, writer = false, closed = false) {
  return {
    viewerCanUpdate: writer,
    pullRequest: { author: "Aria", draft: true, state: closed ? "PULL_REQUEST_STATE_CLOSED" : "PULL_REQUEST_STATE_OPEN" },
    reviewers: [{ login: "Morgan", requested: true, ...reviewer }],
  } as PullRequestDetail;
}

it("offers reviews to individual invitees on open drafts and reserves requests for writers", () => {
  const reader = reviewAccess(detail({}), "MORGAN");
  expect(reader.review).toBe(true);
  expect(reader.request).toBe(false);
  expect(reader.choose()).toBe("approve");
  expect(reviewAccess(detail({ isTeam: true }), "Morgan").review).toBe(false);
  expect(reviewAccess(detail({}), "").review).toBe(false);
  expect(reviewAccess(detail({}, true), "Sam").request).toBe(true);
  expect(reviewAccess(detail({}, true, true), "Morgan")).toMatchObject({ review: false, request: false });
});

it("prefers drafts to the previous verdict, always constraining authors to comment", () => {
  const d = detail({ state: "PULL_REQUEST_REVIEW_STATE_CHANGES_REQUESTED" }, true);
  const me = reviewAccess(d, "morgan");
  expect(me.choose()).toBe("request-changes");
  expect(me.choose("comment")).toBe("comment");
  expect(reviewAccess(d, "ARIA").choose("approve")).toBe("comment");
  expect(reviewAccess(d, "Aria").choose("request-changes")).toBe("comment");
  expect(reviewAccess(detail({ state: "PULL_REQUEST_REVIEW_STATE_DISMISSED" }), "morgan").mine).toBeNull();
});

it("counts trimmed Unicode code points and permits an empty approval only", () => {
  expect(bodyStatus(" \n", "approve").problem).toBe("");
  for (const v of ["comment", "request-changes"] as const) expect(bodyStatus(" \t", v).problem).toBeTruthy();
  const text = "🧪".repeat(65536);
  expect(bodyStatus(" " + text + "\n", "comment")).toEqual({ body: text, length: 65536, problem: "" });
  expect(bodyStatus(text + "x", "approve").problem).toBeTruthy();
});

it("keeps teams distinct, deduplicates by login, and only addresses teams of this repository", () => {
  expect(teamLogin("Acme/repo", "acme/Dev-tools")).toBe("acme/dev-tools");
  for (const invalid of ["other/ios", "acme/", "acme/ui/x", "acme/u i", "dev"]) {
    expect(teamLogin("Acme/repo", invalid)).toBe("");
  }
  const candidates = [
    { login: "Mo", kind: "REVIEWER_KIND_USER", isRequested: true },
    { login: "mo", kind: "REVIEWER_KIND_USER" },
    { login: "mo", kind: "REVIEWER_KIND_TEAM", isRequested: true },
    { login: "Aria", kind: "REVIEWER_KIND_USER" },
    { login: "old", kind: "REVIEWER_KIND_UNSPECIFIED" },
  ] as ReviewerCandidate[];
  const [all, pending] = reviewers("aria", [], candidates, [], "", "");
  expect(all).toHaveLength(0);
  expect(pending.map(r => reviewerKey(r.person))).toEqual(["user:mo", "team:mo"]);
});

it("offers re-requests, limits recents, and excludes unrelated suggestions from a search", () => {
  const former = [{ login: "jules", requested: false }, { login: "bot", isBot: true }] as PullRequestReviewer[];
  let recent: Reviewer[] = [];
  for (const login of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "B"]) recent = rememberReviewer(recent, { login, kind: "user" });
  expect(recent.map(r => r.login)).toEqual(["B", "i", "h", "g", "f", "e", "d", "c"]);
  const [rows] = reviewers("aria", former, [], recent, "", "");
  expect(rows.at(-1)).toMatchObject({ label: "Re-request", person: { login: "jules" } });
  expect(rows).toHaveLength(9);
  const [team] = reviewers("aria", former, [], recent, "org/ui", "org/ui");
  expect(team.map(r => reviewerKey(r.person))).toEqual(["team:org/ui"]);
});
