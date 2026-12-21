// @vitest-environment node
import { describe, expect, it } from "vitest";
import { reviewLine, reviewMenu, reviewRouting, taskMenu, type ReviewRouting } from "./reviewRouting";
import { taskRouting, type TaskThread } from "./taskRouting";

const REF = { slug: "o/r", number: 7 };
const HEAD = "a".repeat(40);
const OLD = "c".repeat(40);

function thread(id: string, o: Partial<Omit<TaskThread, "id">> = {}): TaskThread {
  return { id, name: `Thread ${id}`, archived: false, activity: 0, links: true, user: true, role: "none", reviewHeadSha: "", reviewedAt: 0, ...o };
}
const review = (id: string, sha: string, at: number, o: Partial<Omit<TaskThread, "id">> = {}) => thread(id, { role: "review", reviewHeadSha: sha, reviewedAt: at, ...o });

/** The routing as strings: state, named thread, default, then the menu in order. */
function route(threads: TaskThread[], o: { headSha?: string; isProject?: boolean } = {}) {
  const r = reviewRouting({ ref: REF, headSha: o.headSha ?? HEAD, threads, isProject: o.isProject ?? true });
  const s = (t: ReviewRouting["default"]) => (t.kind === "new" ? `new${t.clones ? `(${t.clones})` : ""}` : `${t.kind}:${t.threadId}`);
  return { state: r.state, thread: r.thread?.id ?? null, default: s(r.default), menu: r.targets.map(s) };
}

describe("reviewRouting", () => {
  it.each([
    {
      name: "a: no review thread: a new thread by default, first, then the linking threads by activity",
      threads: [thread("b", { activity: 5 }), thread("c", { activity: 9 })],
      want: { state: "none", thread: null, default: "new", menu: ["new", "other:c", "other:b"] },
    },
    {
      name: "a: nothing links it: a new thread only",
      threads: [thread("b", { links: false })],
      want: { state: "none", thread: null, default: "new", menu: ["new"] },
    },
    {
      name: "a: archived linking threads and child threads are left out",
      threads: [thread("b", { archived: true }), thread("child", { user: false, activity: 99 }), thread("c")],
      want: { state: "none", thread: null, default: "new", menu: ["new", "other:c"] },
    },
    {
      name: "a: an archived review thread is no review thread, and is left out like any archived thread",
      threads: [review("r", OLD, 50, { archived: true }), thread("c")],
      want: { state: "none", thread: null, default: "new", menu: ["new", "other:c"] },
    },
    {
      name: "a: a child's review link does not count",
      threads: [review("child", HEAD, 50, { user: false })],
      want: { state: "none", thread: null, default: "new", menu: ["new"] },
    },
    {
      name: "a: the repository is no project: the new thread clones it first",
      threads: [],
      isProject: false,
      want: { state: "none", thread: null, default: `new(${REF.slug})`, menu: [`new(${REF.slug})`] },
    },
    {
      name: "b: a review on another head: re-review there by default, then a new thread",
      threads: [review("r", OLD, 50), thread("plain", { activity: 99 })],
      want: { state: "changed", thread: "r", default: "other:r", menu: ["other:r", "new"] },
    },
    {
      name: "b: several reviews: most recent review first (not most recent activity), plain links left out",
      threads: [review("r1", OLD, 10, { activity: 99 }), review("r2", OLD, 30), review("r3", "", 20), thread("plain", { activity: 100 })],
      want: { state: "changed", thread: "r2", default: "other:r2", menu: ["other:r2", "other:r3", "other:r1", "new"] },
    },
    {
      name: "b: the recorded head unknown: changed",
      threads: [review("r", "", 50)],
      want: { state: "changed", thread: "r", default: "other:r", menu: ["other:r", "new"] },
    },
    {
      name: "c: a review on this head, case aside: open it, then a new thread",
      threads: [review("r", HEAD.toUpperCase(), 50), thread("plain")],
      want: { state: "current", thread: "r", default: "open:r", menu: ["open:r", "new"] },
    },
    {
      name: "c: an older review on this head beats a newer one elsewhere",
      threads: [review("old", HEAD, 10), review("new", OLD, 30)],
      want: { state: "current", thread: "old", default: "open:old", menu: ["open:old", "new"] },
    },
    {
      name: "c: the pull request's head unknown: never claims a change",
      threads: [review("r1", OLD, 10), review("r2", OLD, 30)],
      headSha: "",
      want: { state: "current", thread: "r2", default: "open:r2", menu: ["open:r2", "new"] },
    },
  ])("$name", ({ threads, headSha, isProject, want }) => {
    expect(route(threads, { headSha, isProject })).toEqual(want);
  });
});

describe("reviewMenu", () => {
  const labels = (threads: TaskThread[], isProject = true) => {
    const m = reviewMenu(reviewRouting({ ref: REF, headSha: HEAD, threads, isProject }));
    return { label: m.label, title: m.title, items: m.items.map((i) => (i.hint ? `${i.text} (${i.hint})` : i.text)), default: m.default.kind };
  };

  it.each([
    {
      name: "a",
      threads: [thread("b", { name: "Fix the resize race" })],
      isProject: false,
      want: { label: "Review in new thread", title: "Review it (read-only, nothing is submitted)", items: [`New thread (Clones ${REF.slug} first)`, "Fix the resize race"], default: "new" },
    },
    {
      name: "b",
      threads: [review("r", OLD, 5, { name: "Review #7" }), review("s", OLD, 2, { name: "  " })],
      want: { label: "Re-review in same thread", title: "Review what changed (read-only, nothing is submitted)", items: ["Review #7", "s", "New thread"], default: "other" },
    },
    {
      name: "c",
      threads: [review("r", HEAD, 5, { name: "Review #7" })],
      want: { label: "Open thread", title: "Review it (read-only, nothing is submitted)", items: ["Open thread", "New thread"], default: "open" },
    },
  ])("$name", ({ threads, isProject, want }) => {
    expect(labels(threads, isProject)).toEqual(want);
  });

  it("other kinds keep taskRouting's labels", () => {
    const r = taskRouting({ selection: "a", ref: REF, threads: [thread("a"), thread("b", { name: "Fix it", activity: 1 })], isProject: true });
    const m = taskMenu("checks", "Fix", r);
    expect({ label: m.label, title: m.title, items: m.items.map((i) => i.text) }).toEqual({ label: "Fix in this thread", title: "Fix the failing checks", items: ["In this thread", "In Fix it", "In a new thread"] });
  });
});

describe("reviewLine", () => {
  const t = (headSha: string) => ({ id: "r", name: "Review", headSha });
  it.each([
    { name: "none: the row keeps its line", r: { state: "none" as const, thread: null }, head: HEAD, running: false, want: null },
    { name: "changed", r: { state: "changed" as const, thread: t(OLD) }, head: HEAD, running: false, want: { lead: "Changed since", tail: "reviewed ccccccc" } },
    { name: "changed while running: still what changed", r: { state: "changed" as const, thread: t(OLD) }, head: HEAD, running: true, want: { lead: "Changed since", tail: "reviewed ccccccc" } },
    { name: "changed, the recorded head unknown", r: { state: "changed" as const, thread: t("") }, head: HEAD, running: false, want: { lead: "", tail: "reviewed an earlier version" } },
    { name: "current, running", r: { state: "current" as const, thread: t(HEAD) }, head: HEAD, running: true, want: { lead: "", tail: "is reviewing aaaaaaa" } },
    { name: "current, done", r: { state: "current" as const, thread: t(HEAD) }, head: HEAD, running: false, want: { lead: "", tail: "reviewed aaaaaaa" } },
    { name: "current, the pull request's head unknown: the recorded one", r: { state: "current" as const, thread: t(OLD) }, head: "", running: false, want: { lead: "", tail: "reviewed ccccccc" } },
    { name: "current, both unknown", r: { state: "current" as const, thread: t("") }, head: "", running: true, want: { lead: "", tail: "is reviewing it" } },
  ])("$name", ({ r, head, running, want }) => {
    expect(reviewLine(r, head, running)).toEqual(want);
  });
});
