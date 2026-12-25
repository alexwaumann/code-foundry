// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { PrWorkView, WorkPlaceView } from "@/api/prWork";
import { reviewLine, reviewMenu, reviewRoutingOf, taskMenu, type ReviewRouting } from "./reviewRouting";
import { routingOf } from "./taskRouting";

const REF = { slug: "o/r", number: 7 };
const HEAD = "a".repeat(40);
const OLD = "c".repeat(40);

const place = (threadId: string, o: { asks?: boolean; opens?: boolean } = {}): WorkPlaceView => ({ threadId, asks: o.asks ?? false, opens: o.opens ?? false });
const NEW = place("");
const names: Record<string, string> = { b: "Fix the resize race", r: "Review #7", s: "  " };
const name = (id: string) => names[id]?.trim() || id;

/** Work with this review route, and no other place for a fix than a new thread. */
function work(goes: WorkPlaceView, places: WorkPlaceView[], reviewed: PrWorkView["reviewed"] = null, clones = ""): PrWorkView {
  return { fix: { goes: NEW, places: [NEW] }, review: { goes, places }, reviewed, clones };
}

/** The routing as strings: state, named thread, default, then the menu in order. */
function route(w: PrWorkView) {
  const r = reviewRoutingOf(w, name);
  const s = (t: ReviewRouting["default"]) => (t.kind === "new" ? `new${t.clones ? `(${t.clones})` : ""}` : `${t.kind}:${t.threadId}`);
  return { state: r.state, thread: r.thread && `${r.thread.name}@${r.thread.headSha.slice(0, 1)}`, default: s(r.default), menu: r.targets.map(s) };
}

// Which thread reviews is the daemon's (internal/command/prwork_test.go); the window names it.
describe("reviewRoutingOf", () => {
  it.each([
    {
      name: "none: a new thread by default, then the linking threads",
      w: work(NEW, [NEW, place("c"), place("b")]),
      want: { state: "none", thread: null, default: "new", menu: ["new", "other:c", "other:b"] },
    },
    {
      name: "none: the thread that asks goes by its name too",
      w: work(NEW, [NEW, place("b", { asks: true })]),
      want: { state: "none", thread: null, default: "new", menu: ["new", "other:b"] },
    },
    {
      name: "none: the new thread clones first",
      w: work(NEW, [NEW], null, REF.slug),
      want: { state: "none", thread: null, default: `new(${REF.slug})`, menu: [`new(${REF.slug})`] },
    },
    {
      name: "changed: re-review the one handed a review last",
      w: work(place("r"), [place("r"), place("s"), NEW], { threadId: "r", head: OLD, current: false }),
      want: { state: "changed", thread: "Review #7@c", default: "other:r", menu: ["other:r", "other:s", "new"] },
    },
    {
      name: "changed, the head it was handed not known",
      w: work(place("r"), [place("r"), NEW], { threadId: "r", head: "", current: false }),
      want: { state: "changed", thread: "Review #7@", default: "other:r", menu: ["other:r", "new"] },
    },
    {
      name: "current: open it, then a new thread",
      w: work(place("r", { opens: true }), [place("r", { opens: true }), NEW], { threadId: "r", head: HEAD, current: true }),
      want: { state: "current", thread: "Review #7@a", default: "open:r", menu: ["open:r", "new"] },
    },
    {
      name: "a thread without a name, or not known: its id",
      w: work(place("s", { opens: true }), [place("s", { opens: true }), NEW], { threadId: "s", head: HEAD, current: true }),
      want: { state: "current", thread: "s@a", default: "open:s", menu: ["open:s", "new"] },
    },
  ])("$name", ({ w, want }) => {
    expect(route(w)).toEqual(want);
  });
});

describe("reviewMenu", () => {
  const labels = (w: PrWorkView) => {
    const m = reviewMenu(reviewRoutingOf(w, name));
    return { label: m.label, title: m.title, items: m.items.map((i) => (i.hint ? `${i.text} (${i.hint})` : i.text)), default: m.default.kind };
  };

  it.each([
    {
      name: "none",
      w: work(NEW, [NEW, place("b")], null, REF.slug),
      want: { label: "Review in new thread", title: "Review it (read-only, nothing is submitted)", items: [`New thread (Clones ${REF.slug} first)`, "Fix the resize race"], default: "new" },
    },
    {
      name: "changed",
      w: work(place("r"), [place("r"), place("s"), NEW], { threadId: "r", head: OLD, current: false }),
      want: { label: "Re-review in same thread", title: "Review what changed (read-only, nothing is submitted)", items: ["Review #7", "s", "New thread"], default: "other" },
    },
    {
      name: "current",
      w: work(place("r", { opens: true }), [place("r", { opens: true }), NEW], { threadId: "r", head: HEAD, current: true }),
      want: { label: "Open thread", title: "Review it (read-only, nothing is submitted)", items: ["Open thread", "New thread"], default: "open" },
    },
  ])("$name", ({ w, want }) => {
    expect(labels(w)).toEqual(want);
  });

  it("other kinds keep the fix route's labels", () => {
    const r = routingOf({ goes: place("a", { asks: true }), places: [place("a", { asks: true }), place("b"), NEW] }, "", name);
    const m = taskMenu("checks", "Fix", r);
    expect({ label: m.label, title: m.title, items: m.items.map((i) => i.text) }).toEqual({ label: "Fix in this thread", title: "Fix the failing checks", items: ["In this thread", "In Fix the resize race", "In a new thread"] });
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
