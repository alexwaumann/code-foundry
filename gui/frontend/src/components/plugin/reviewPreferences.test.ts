import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { useMergeDefaultsStore, mergeMethodDefault } from "@/stores/mergeDefaults";
import { useReviewerRecentsStore } from "@/stores/reviewerRecents";
import { useReviewPreferences } from "./reviewPreferences";

const model = { repo: "Org/Project", number: 8 };
const page = { key: "detail", title: "PR", html: "", preferencesId: "bound", model, details: { labels: {} }, bundle: {
  entry: "ui/index.html", assets: {}, reads: ["pr.detail", "pr.reviewers"], commands: ["pr.merge", "pr.review.request"],
} };
afterEach(() => {
  cleanup();
  useReviewerRecentsStore.setState({ bySlug: {} });
  useMergeDefaultsStore.setState({ bySlug: {} });
});

it("shares preferences only with authorized views of the same repository", () => {
  const { result } = renderHook(() => useReviewPreferences(page, false));
  const other = renderHook(() => useReviewPreferences({ ...page, model: { repo: "org/project", number: 9 } }, false));
  const reviewer = { login: "Kai", kind: "user" };
  act(() => {
    result.current.requested({ ...model, ...reviewer, number: 9 });
    result.current.requested({ ...model, ...reviewer, requested: false });
    result.current.change({ action: "method", method: "invalid" });
  });
  expect(other.result.current.controls).toEqual({ recentReviewers: [], mergeMethod: null });
  act(() => {
    result.current.searched(model, { candidates: [{ login: "kai", kind: "REVIEWER_KIND_USER", name: "Kai Chen" }] });
    result.current.requested({ ...model, ...reviewer, requested: true, name: "Page supplied" });
    result.current.change({ action: "method", method: "squash" });
  });
  expect(mergeMethodDefault(model.repo)).toBe("squash");
  expect(other.result.current.controls).toMatchObject({ recentReviewers: [{ ...reviewer, name: "Kai Chen" }], mergeMethod: "squash" });
  const separate = renderHook(() => useReviewPreferences({ ...page, model: { ...model, repo: "org/other" } }, false));
  expect(separate.result.current.controls).toEqual({ recentReviewers: [], mergeMethod: null });
  act(() => { other.result.current.change({ action: "forget", ...reviewer }); });
  expect(result.current.controls.recentReviewers).toEqual([]);
});

it("does not project preferences into unscoped, executable, read-only or captured views", () => {
  for (const view of [{ ...page, model: {} }, { ...page, packaged: true }, { ...page, bundle: { ...page.bundle, commands: [] } }, page]) {
    const { result } = renderHook(() => useReviewPreferences(view, view === page));
    act(() => { result.current.change({ action: "method", method: "merge" }); });
    expect(result.current.controls).toEqual({});
    expect(mergeMethodDefault(model.repo)).toBeUndefined();
  }
});

it("finds nobody in a search whose page selected other fields", () => {
  const { result } = renderHook(() => useReviewPreferences(page, false));
  act(() => {
    result.current.searched(model, { candidates: [{ name: "Kai Chen" }, { login: "kai", name: "Kai Chen" }] });
    result.current.requested({ ...model, login: "kai", kind: "user", requested: true });
  });
  expect(result.current.controls.recentReviewers).toEqual([{ login: "kai", kind: "user", name: "", avatarUrl: "" }]);
});
