import { beforeEach, describe, expect, it } from "vitest";
import { addRecentReviewer, RECENT_REVIEWERS_MAX, useReviewerRecentsStore, type RecentReviewer } from "./reviewerRecents";

const person = (login: string, name = ""): RecentReviewer => ({ login, name, kind: "user" });
const logins = (slug: string) => (useReviewerRecentsStore.getState().bySlug[slug] ?? []).map((r) => r.login);

beforeEach(() => {
  useReviewerRecentsStore.setState({ bySlug: {} });
  localStorage.clear();
});

describe("reviewer recents", () => {
  it("adds newest first, moves a repeat to the front, and caps the list", () => {
    addRecentReviewer("o/r", person("ana"));
    addRecentReviewer("o/r", person("kim"));
    expect(logins("o/r")).toEqual(["kim", "ana"]);
    addRecentReviewer("o/r", person("ANA", "Ana")); // same login, any case: moved, updated
    expect(logins("o/r")).toEqual(["ANA", "kim"]);
    expect(useReviewerRecentsStore.getState().bySlug["o/r"]?.[0]?.name).toBe("Ana");
    for (let i = 0; i < 10; i++) addRecentReviewer("o/r", person(`p${String(i)}`));
    expect(logins("o/r")).toHaveLength(RECENT_REVIEWERS_MAX);
    expect(logins("o/r")[0]).toBe("p9");
    expect(logins("o/r")).not.toContain("kim");
  });

  it("keeps repositories apart (slugs in any case) and tells a team from a user", () => {
    addRecentReviewer("O/R", person("ana"));
    addRecentReviewer("o/other", person("kim"));
    addRecentReviewer("o/r", { login: "acme/core", name: "", kind: "team" });
    addRecentReviewer("o/r", { login: "ana", name: "", kind: "team" });
    expect(logins("o/r")).toEqual(["ana", "acme/core", "ana"]);
    expect(logins("o/other")).toEqual(["kim"]);
  });

  it("persists to localStorage and rehydrates, dropping what an older build kept beside", async () => {
    addRecentReviewer("o/r", person("ana", "Ana"));
    const raw = localStorage.getItem("code-foundry.reviewerRecents") ?? "{}";
    expect((JSON.parse(raw) as { state: unknown }).state).toEqual({ bySlug: { "o/r": [person("ana", "Ana")] } });
    useReviewerRecentsStore.setState({ bySlug: {} });
    localStorage.setItem("code-foundry.reviewerRecents", JSON.stringify({ state: { bySlug: { "o/r": [{ login: "ana", name: "Ana", avatarUrl: "https://a/ana", kind: "user" }, { login: 3 }] } }, version: 1 }));
    await useReviewerRecentsStore.persist.rehydrate();
    expect(useReviewerRecentsStore.getState().bySlug["o/r"]).toEqual([person("ana", "Ana")]);
  });
});
