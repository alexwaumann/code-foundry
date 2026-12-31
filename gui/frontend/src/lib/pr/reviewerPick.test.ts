import { describe, expect, it } from "vitest";
import type { PullRequestReviewerView, ReviewerCandidateView } from "@/api/gh";
import { requestLabel, reviewerInitials, reviewerKeys, reviewerPick, reviewerQuery, teamLogin, type ReviewerPickInput } from "./reviewerPick";

const reviewer = (login: string, o: Partial<PullRequestReviewerView> = {}): PullRequestReviewerView => ({
  login,
  isTeam: false,
  isBot: false,
  avatarUrl: "",
  state: "approved",
  submittedAtMs: null,
  requested: false,
  stale: false,
  ...o,
});
const candidate = (login: string, name = "", o: Partial<ReviewerCandidateView> = {}): ReviewerCandidateView => ({ login, name, kind: "user", isRequested: false, ...o });

const base: ReviewerPickInput = { repo: "acme/app", author: "octocat", query: "", picked: [], reviewers: [], recents: [], found: null };
const titles = (input: Partial<ReviewerPickInput>) => reviewerPick({ ...base, ...input }).groups.map((g) => g.title);
const rows = (input: Partial<ReviewerPickInput>, group = 0) =>
  reviewerPick({ ...base, ...input }).groups[group]?.rows.map((r) => `${r.person.login}${r.asked ? " (asked)" : ""}${r.picked ? " (picked)" : ""}`);

describe("reviewerPick", () => {
  it("with nothing typed suggests who reviewed it, then the recents, without the author or a bot", () => {
    const input = {
      reviewers: [reviewer("kim"), reviewer("ana", { requested: true, state: "" as const }), reviewer("ci-bot", { isBot: true })],
      recents: [{ login: "lee", kind: "user" as const, name: "Lee Park" }, { login: "KIM", kind: "user" as const, name: "Kim Ode" }, { login: "octocat", kind: "user" as const, name: "" }],
    };
    expect(titles(input)).toEqual(["Suggested"]);
    expect(rows(input)).toEqual(["kim", "ana (asked)", "lee"]);
    // The recents' name fills in the reviewer's that the detail does not give.
    expect(reviewerPick({ ...base, ...input }).groups[0]?.rows[0]?.person.name).toBe("Kim Ode");
  });

  it("puts the picked first, and takes them out of the rest", () => {
    const input = { picked: [{ login: "lee", kind: "user" as const, name: "" }], recents: [{ login: "lee", kind: "user" as const, name: "" }, { login: "kim", kind: "user" as const, name: "" }] };
    expect(titles(input)).toEqual(["Picked", "Suggested"]);
    expect(rows(input, 0)).toEqual(["lee (picked)"]);
    expect(rows(input, 1)).toEqual(["kim"]);
    expect(reviewerKeys(reviewerPick({ ...base, ...input }).groups)).toEqual(["user:lee", "user:kim"]);
  });

  it("matches what it knows at once, and GitHub's matches once they are in, with only the pending requests that match", () => {
    const input = { query: "ma", recents: [{ login: "mara-okafor", kind: "user" as const, name: "Mara Okafor" }, { login: "kim", kind: "user" as const, name: "" }] };
    expect(reviewerPick({ ...base, ...input })).toMatchObject({ searching: true, empty: "" });
    expect(rows(input)).toEqual(["mara-okafor"]);
    const found = { query: "ma", candidates: [candidate("zed", "", { isRequested: true }), candidate("marek", "Marek Kowal", { isRequested: true }), candidate("emma-tran", "Emma Tran"), candidate("mara-okafor", "Mara Okafor")] };
    expect(titles({ ...input, found })).toEqual(["Matches “ma”"]);
    expect(rows({ ...input, found })).toEqual(["mara-okafor", "marek (asked)", "emma-tran"]);
    expect(reviewerPick({ ...base, ...input, found }).searching).toBe(false);
    // An answer for another query is not this one's.
    expect(reviewerPick({ ...base, ...input, query: "mar", found }).searching).toBe(true);
  });

  it("asks GitHub from two characters, and never for a team", () => {
    expect(reviewerQuery(" @m ")).toBe("");
    expect(reviewerQuery("@ma")).toBe("ma");
    expect(reviewerQuery("acme/core")).toBe("");
    expect(reviewerPick({ ...base, query: "m" }).searching).toBe(false);
  });

  it("takes a team of the repository's owner as org/team", () => {
    expect(teamLogin("acme/app", "Acme/Core")).toBe("acme/core");
    expect(teamLogin("acme/app", "other/core")).toBe("");
    expect(teamLogin("acme/app", "acme/core/x")).toBe("");
    expect(rows({ query: "acme/platform" })).toEqual(["acme/platform"]);
    expect(reviewerPick({ ...base, query: "acme/platform" }).groups[0]?.rows[0]?.person.kind).toBe("team");
    expect(reviewerPick({ ...base, query: "other/platform" })).toMatchObject({ groups: [], empty: "Enter a team as acme/team." });
  });

  it("says when nobody matches", () => {
    expect(reviewerPick({ ...base, query: "zz", found: { query: "zz", candidates: [] } }).empty).toBe("Nobody matches “zz”.");
    expect(reviewerPick({ ...base }).empty).toBe("");
  });
});

describe("reviewer words", () => {
  it("draws two letters for a person, and counts the reviews on the button", () => {
    expect(reviewerInitials({ login: "ada-zimmerman", kind: "user", name: "" })).toBe("AZ");
    expect(reviewerInitials({ login: "x", kind: "user", name: "Mara Okafor" })).toBe("MO");
    expect(reviewerInitials({ login: "kim", kind: "user", name: "" })).toBe("KI");
    expect([0, 1, 2].map(requestLabel)).toEqual(["Request reviews", "Request 1 review", "Request 2 reviews"]);
  });
});
