import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import { useThreadsStore } from "@/stores/threads";
import { useUiStore } from "@/stores/ui";
import { addThreads, CF, FEAT, FIX, seedWorld, thread } from "@/test/projectsWorld";
import { decodeTaskThreads, encodeTaskThread, userThread, useTaskRouting } from "./useTaskRouting";

const REF = { slug: "alexwaumann/code-foundry", number: 145 };
const HEAD = "b".repeat(40);
const PR = { repoSlug: "alexwaumann/code-foundry", headSha: HEAD };
const LINK = { slug: REF.slug, number: REF.number, url: "", linkedAt: null, role: "none" as const, reviewHeadSha: "", reviewedAt: null };

describe("userThread", () => {
  const byId = { parent: {}, ember: {} };
  it.each([
    { name: "a thread no thread created", t: { createdBy: "", owner: "", resident: undefined }, want: true },
    { name: "a child whose creator is alive", t: { createdBy: "parent", owner: "", resident: undefined }, want: false },
    { name: "a child whose creator is gone (shown in the sidebar)", t: { createdBy: "gone", owner: "", resident: undefined }, want: true },
    { name: "Ember's thread", t: { createdBy: "", owner: "", resident: "ember" }, want: true },
    { name: "a plugin's thread", t: { createdBy: "", owner: "my-plugin", resident: undefined }, want: false },
    { name: "another resident", t: { createdBy: "", owner: "", resident: "other" }, want: false },
  ])("$name", ({ t, want }) => {
    expect(userThread(t, byId)).toBe(want);
  });
});

describe("encodeTaskThread", () => {
  it("decodes back what routing reads", () => {
    const review = { ...LINK, role: "review" as const, reviewHeadSha: "abc", reviewedAt: 40 };
    const keys = [
      encodeTaskThread(thread("s-1", { name: "a\u0000b", lastActivityAtMs: 50, archivedAtMs: 3 }), LINK, false),
      encodeTaskThread(thread("s-2", { name: "", lastActivityAtMs: null, createdAtMs: 7 }), null, true),
      encodeTaskThread(thread("s-3", { lastActivityAtMs: null, createdAtMs: null }), null, false),
      encodeTaskThread(thread("s-4", { lastActivityAtMs: 9 }), review, true),
      encodeTaskThread(thread("s-5", { lastActivityAtMs: 9 }), { ...review, reviewHeadSha: "", reviewedAt: null }, true),
    ];
    const none = { role: "none", reviewHeadSha: "", reviewedAt: 0 };
    expect(decodeTaskThreads(keys)).toEqual([
      { id: "s-1", name: "a\u0000b", archived: true, activity: 50, links: true, user: false, ...none },
      { id: "s-2", name: "", archived: false, activity: 7, links: false, user: true, ...none },
      { id: "s-3", name: "s-3", archived: false, activity: 0, links: false, user: false, ...none },
      { id: "s-4", name: "s-4", archived: false, activity: 9, links: true, user: true, role: "review", reviewHeadSha: "abc", reviewedAt: 40 },
      { id: "s-5", name: "s-5", archived: false, activity: 9, links: true, user: true, role: "review", reviewHeadSha: "", reviewedAt: 0 },
    ]);
  });
});

describe("useTaskRouting", () => {
  beforeEach(() => {
    seedWorld();
    addThreads(
      thread("t-here", { worktreePath: CF, lastActivityAtMs: 1, linkedPullRequests: [LINK] }),
      thread("t-old", { worktreePath: FIX, lastActivityAtMs: 10, linkedPullRequests: [LINK] }),
      thread("t-recent", { worktreePath: FEAT, lastActivityAtMs: 90, linkedPullRequests: [LINK] }),
      thread("t-ember", { lastActivityAtMs: 99, resident: "ember", linkedPullRequests: [LINK] }),
      thread("t-child", { lastActivityAtMs: 120, createdBy: "t-recent", linkedPullRequests: [LINK] }),
      thread("t-plugin", { lastActivityAtMs: 130, owner: "a-plugin", linkedPullRequests: [LINK] }),
      thread("t-renamed", { worktreePath: FEAT, lastActivityAtMs: 5, linkedPullRequests: [{ ...LINK, slug: "alexwaumann/foundry" }] }),
      thread("t-unlinked", { lastActivityAtMs: 200 }),
    );
    act(() => {
      useUiStore.getState().select({ kind: "thread", id: "t-here" });
    });
  });

  const ids = (r: ReturnType<typeof useTaskRouting>["tasks"]) => r.targets.map((t) => (t.threadId === null ? "new" : `${t.kind}:${t.threadId}`));

  it("lists the user's threads that link it, this one first, Ember included, children and plugins' left out; matches a renamed repository", () => {
    const { result } = renderHook(() => useTaskRouting(REF, { repoSlug: "alexwaumann/foundry", headSha: HEAD }));
    expect(ids(result.current.tasks)).toEqual(["this:t-here", "other:t-ember", "other:t-recent", "other:t-old", "other:t-renamed", "new"]);
    expect(result.current.tasks.default).toBe(result.current.tasks.targets[0]);
    // The review rows: the selected thread links it, yet a review starts in a new thread; the linking threads follow by activity.
    expect(ids(result.current.review)).toEqual(["new", "other:t-ember", "other:t-recent", "other:t-old", "other:t-renamed", "other:t-here"]);
    expect(result.current.review.default.kind).toBe("new");
  });

  it("a child whose creator was removed is the user's again", () => {
    const { result } = renderHook(() => useTaskRouting(REF, PR));
    act(() => {
      useThreadsStore.setState((s) => {
        const { "t-recent": _gone, ...byId } = s.byId;
        return { byId, order: s.order.filter((id) => id !== "t-recent") };
      });
    });
    expect(ids(result.current.tasks)).toEqual(["this:t-here", "other:t-child", "other:t-ember", "other:t-old", "new"]);
  });

  it("keeps its result while a thread it does not read changes, or a field routing does not read", () => {
    const ref = REF;
    const pr = PR;
    const { result } = renderHook(() => useTaskRouting(ref, pr));
    const before = result.current;
    addThreads(thread("s-unrelated", { lastActivityAtMs: 1 }));
    addThreads({ ...thread("t-old", { worktreePath: FIX, lastActivityAtMs: 10, linkedPullRequests: [LINK] }), statusReason: "permission: Bash" });
    expect(result.current).toBe(before);
    addThreads(thread("t-old", { worktreePath: FIX, lastActivityAtMs: 200, linkedPullRequests: [LINK] }));
    expect(result.current).not.toBe(before);
  });

  it("routes the review rows by the review link: the most recent review on another head is re-reviewed, then on this head it opens", () => {
    const review = (sha: string, at: number) => ({ ...LINK, role: "review" as const, reviewHeadSha: sha, reviewedAt: at });
    addThreads(thread("t-old", { worktreePath: FIX, lastActivityAtMs: 10, linkedPullRequests: [review("c".repeat(40), 50)] }));
    const { result } = renderHook(() => useTaskRouting(REF, PR));
    expect(result.current.review).toMatchObject({ state: "changed", thread: { id: "t-old", headSha: "c".repeat(40) } });
    // A thread holding a plain row and a review row for it (old and new slug): the review row counts.
    addThreads(thread("t-recent", { worktreePath: FEAT, lastActivityAtMs: 90, linkedPullRequests: [{ ...LINK, slug: "alexwaumann/foundry" }, review(HEAD.toUpperCase(), 60)] }));
    expect(result.current.review).toMatchObject({ state: "current", thread: { id: "t-recent" }, default: { kind: "open", threadId: "t-recent" } });
    // A snoozed review thread is still the review thread; an archived one is not.
    addThreads(thread("t-recent", { worktreePath: FEAT, lastActivityAtMs: 90, snoozedUntilMs: Date.now() + 60_000, linkedPullRequests: [review(HEAD, 60)] }));
    expect(result.current.review).toMatchObject({ state: "current", thread: { id: "t-recent" } });
    addThreads(thread("t-recent", { worktreePath: FEAT, lastActivityAtMs: 90, archivedAtMs: 1, linkedPullRequests: [review(HEAD, 60)] }));
    expect(result.current.review).toMatchObject({ state: "changed", thread: { id: "t-old" } });
    addThreads(thread("t-recent", { worktreePath: FEAT, lastActivityAtMs: 90, linkedPullRequests: [{ ...LINK, slug: "alexwaumann/foundry" }, review(HEAD.toUpperCase(), 60)] }));
    // The other kinds route as before.
    expect(ids(result.current.tasks)).toEqual(["this:t-here", "other:t-ember", "other:t-recent", "other:t-old", "new"]);
  });
});
