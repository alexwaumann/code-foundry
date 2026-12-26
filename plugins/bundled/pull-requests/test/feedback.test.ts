import { expect, it } from "bun:test";
import type { PullRequestDetail, PullRequestNeed, PullRequestReviewer, ReviewerCandidate } from "@cf/view";
import { bodyStatus, ended, rememberReviewer, reviewAccess, reviewerKey, reviewers, teamLogin, type Reviewer } from "../src/feedback";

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
  expect(reader.choose()).toBe("approve");
  expect(reviewAccess(detail({ kind: "team" }, false, false, [{ kind: "review", reason: "team" }]), "Morgan").review).toBe(true);
  expect(reviewAccess(detail({}, false, false, []), "Morgan").review).toBe(false);
  expect(reviewAccess(detail({}, false, false, [{ kind: "review", reason: "new-commits" }]), "Morgan")).toMatchObject({ review: false, again: "new-commits" });
  expect(reviewAccess(detail({}, true), "Sam").request).toBe(true);
  expect(reviewAccess(detail({}, true, true), "Morgan")).toMatchObject({ review: false, request: false });
});

it("prefers drafts to the previous verdict, always constraining authors to comment", () => {
  const d = detail({ state: "changes-requested" }, true);
  const me = reviewAccess(d, "morgan");
  expect(me.choose()).toBe("request-changes");
  expect(me.choose("comment")).toBe("comment");
  expect(reviewAccess(d, "ARIA").choose("approve")).toBe("comment");
  expect(reviewAccess(d, "Aria").choose("request-changes")).toBe("comment");
  expect(reviewAccess(detail({ state: "dismissed" }), "morgan").mine).toBeNull();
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
    { login: "Mo", kind: "user", requested: true },
    { login: "mo", kind: "user", requested: false },
    { login: "mo", kind: "team", requested: true },
    { login: "Aria", kind: "user", requested: false },
  ] as ReviewerCandidate[];
  const [all, pending] = reviewers("aria", [], candidates, [], "", "");
  expect(all).toHaveLength(0);
  expect(pending.map(r => reviewerKey(r.person))).toEqual(["user:mo", "team:mo"]);
});

it("offers re-requests, limits recents, and excludes unrelated suggestions from a search", () => {
  const former = [{ kind: "user", login: "jules", requested: false }, { kind: "user", login: "bot", bot: true }] as PullRequestReviewer[];
  let recent: Reviewer[] = [];
  for (const login of ["a", "b", "c", "d", "e", "f", "g", "h", "i", "B"]) recent = rememberReviewer(recent, { login, kind: "user" });
  expect(recent.map(r => r.login)).toEqual(["B", "i", "h", "g", "f", "e", "d", "c"]);
  const [rows] = reviewers("aria", former, [], recent, "", "");
  expect(rows.at(-1)).toMatchObject({ label: "Re-request", person: { login: "jules" } });
  expect(rows).toHaveLength(9);
  const [team] = reviewers("aria", former, [], recent, "org/ui", "org/ui");
  expect(team.map(r => reviewerKey(r.person))).toEqual(["team:org/ui"]);
});

it("takes a closed dialog as an answer and not as an error", () => {
  const answer = (code: "declined" | "cancelled" | "unavailable") => ({ ok: false, code, error: "" }) as const;
  expect(ended(answer("declined"))).toBe(true);
  expect(ended(answer("cancelled"))).toBe(true);
  expect(ended(answer("unavailable"))).toBe(false);
  expect(ended({ ok: true, data: null })).toBe(false);
});
