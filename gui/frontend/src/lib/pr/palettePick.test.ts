import { describe, expect, it } from "vitest";
import type { PullRequestView } from "@/api/gh";
import { prKey, type KnownPr } from "@/lib/knownPrs";
import { pullRequestView } from "@/test/pullRequests";
import { CLOSED_GROUP, commentGroups, mergeGroups, mergeReason, OTHERS_GROUP, READY_GROUP, reviewGroups, reviewReason, stillOpen, THREAD_GROUP, WAITING_GROUP } from "./palettePick";

const known = (o: Partial<PullRequestView> | null = {}, number = 42): KnownPr => ({
  key: prKey("acme/app", number),
  slug: "acme/app",
  number,
  url: "",
  pr: o === null ? null : pullRequestView({ number, ...o }),
  linked: false,
});

const asks = { needs: [{ kind: "review", reason: "requested" }] } as Partial<PullRequestView>;

describe("mergeGroups", () => {
  const thread = new Set([prKey("Acme/App", 7)]);
  it.each([
    ["the thread's, also when it is ready", known({ status: "ready" }, 7), THREAD_GROUP],
    ["ready to merge", known({ status: "ready" }), READY_GROUP],
    ["not ready", known({ status: "checks-failing" }), OTHERS_GROUP],
    ["read only in part", known({ status: "", partial: true }), OTHERS_GROUP],
    ["not read", known(null), OTHERS_GROUP],
  ])("%s", (_, k, want) => {
    expect(mergeGroups(thread).of(k)).toBe(want);
  });

  it("has no thread's rows outside a thread", () => {
    expect(mergeGroups(new Set()).of(known({ status: "ready" }, 7))).toBe(READY_GROUP);
  });
});

describe("reviewGroups", () => {
  const thread = new Set([prKey("acme/app", 7)]);
  it.each([
    ["waiting for the viewer's review, also the thread's", known(asks, 7), WAITING_GROUP],
    ["the thread's", known({}, 7), THREAD_GROUP],
    ["another open one", known({}), OTHERS_GROUP],
    ["not read", known(null), OTHERS_GROUP],
  ])("%s", (_, k, want) => {
    expect(reviewGroups(thread).of(k)).toBe(want);
  });
});

describe("commentGroups", () => {
  const thread = new Set([prKey("acme/app", 7)]);
  it.each([
    ["the thread's, also when it is merged", known({ state: "merged" }, 7), THREAD_GROUP],
    ["another open one", known({ state: "open" }), OTHERS_GROUP],
    ["not read", known(null), OTHERS_GROUP],
    ["merged", known({ state: "merged" }), CLOSED_GROUP],
    ["closed", known({ state: "closed" }), CLOSED_GROUP],
  ])("%s", (_, k, want) => {
    expect(commentGroups(thread).of(k)).toBe(want);
  });

  it("lists the open ones before the merged and closed", () => {
    expect(commentGroups(new Set()).titles).toEqual([THREAD_GROUP, OTHERS_GROUP, CLOSED_GROUP]);
  });
});

describe("mergeReason", () => {
  it.each<[string, Partial<PullRequestView> | null, string]>([
    ["mergeable", { mergeState: "clean", status: "ready" }, ""],
    ["unstable: optional checks fail, GitHub merges", { mergeState: "unstable", status: "checks-failing" }, ""],
    ["GitHub still works it out", { mergeState: "unknown", mergeable: "unknown", status: "open" }, ""],
    ["a draft, before its failing checks", { draft: true, mergeState: "draft", status: "checks-failing" }, "Draft"],
    ["conflicts", { mergeable: "conflicting", mergeState: "dirty", status: "conflicts" }, "Conflicts"],
    ["behind", { mergeState: "behind", status: "behind" }, "Behind base"],
    ["blocked by failing checks", { mergeState: "blocked", status: "checks-failing" }, "CI failing"],
    ["blocked by a requested change", { mergeState: "blocked", status: "changes-requested" }, "Changes requested"],
    ["blocked, waiting on two reviews", { mergeState: "blocked", status: "awaiting-review", reviewRequests: ["a", "b"] }, "Awaiting review · 2"],
    ["blocked by a rule GitHub does not name", { mergeState: "blocked", status: "blocked" }, "Blocked"],
    ["read only in part", { mergeState: "", status: "", partial: true }, ""],
    ["not read", null, ""],
  ])("%s", (_, o, want) => {
    expect(mergeReason(known(o))).toBe(want);
  });
});

describe("reviewReason", () => {
  it("dims the viewer's own: a comment only", () => {
    expect(reviewReason(known({ author: "Alex" }), "alex")).toBe("Yours: comment only");
    expect(reviewReason(known({ author: "sam" }), "alex")).toBe("");
    expect(reviewReason(known({ author: "alex" }), "")).toBe("");
    expect(reviewReason(known(null), "alex")).toBe("");
  });
});

describe("stillOpen", () => {
  it("leaves out merged and closed ones, and keeps one not read", () => {
    expect([known({ state: "open" }), known({ state: "merged" }), known({ state: "closed" }), known(null), known({ state: "unknown" })].map(stillOpen)).toEqual([true, false, false, true, true]);
  });
});
