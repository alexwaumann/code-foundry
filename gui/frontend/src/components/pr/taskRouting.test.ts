// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { TaskKind } from "./readiness";
import type { WorkPlaceView } from "@/api/prWork";
import { buttonLabel, menuHint, menuLabel, prTaskArgs, routingOf, taskVerb } from "./taskRouting";

const REF = { slug: "alexwaumann/code-foundry", number: 145 };

/** A place of the daemon's route: "" for a new thread. */
const place = (threadId: string, o: { asks?: boolean; opens?: boolean } = {}): WorkPlaceView => ({ threadId, asks: o.asks ?? false, opens: o.opens ?? false });

const names: Record<string, string> = { b: "Fix the resize race", c: "  " };
const name = (id: string) => names[id]?.trim() || id;

/** The routing as "kind:id" strings: the default, then the menu in order. */
function route(goes: WorkPlaceView, places: WorkPlaceView[], clones = "", here = true) {
  const r = routingOf({ goes, places }, clones, name, here);
  const s = (t: (typeof r.targets)[number]) => (t.kind === "new" ? `new${t.clones ? `(${t.clones})` : ""}` : `${t.kind}:${t.threadId}`);
  return { default: s(r.default), menu: r.targets.map(s), same: r.targets.includes(r.default) };
}

// Which thread gets a task is the daemon's (internal/command/prwork_test.go); the window names
// the places it gives.
describe("routingOf", () => {
  it.each([
    {
      name: "the thread that asks: this thread, the default",
      goes: place("a", { asks: true }), places: [place("a", { asks: true }), place("b"), place("")],
      want: { default: "this:a", menu: ["this:a", "other:b", "new"], same: true },
    },
    {
      name: "a new thread by default, listed last",
      goes: place(""), places: [place("b"), place("")],
      want: { default: "new", menu: ["other:b", "new"], same: true },
    },
    {
      name: "a review of this head: open, then a new thread",
      goes: place("r", { opens: true }), places: [place("r", { opens: true }), place("")],
      want: { default: "open:r", menu: ["open:r", "new"], same: true },
    },
    {
      name: "a review thread of another head: by its name, the default",
      goes: place("r"), places: [place("r"), place("q"), place("")],
      want: { default: "other:r", menu: ["other:r", "other:q", "new"], same: true },
    },
    {
      name: "a new thread that clones first",
      goes: place(""), places: [place("")], clones: REF.slug,
      want: { default: `new(${REF.slug})`, menu: [`new(${REF.slug})`], same: true },
    },
  ])("$name", ({ goes, places, clones, want }) => {
    expect(route(goes, places, clones)).toEqual(want);
  });

  it("without here, the thread that asks goes by its name", () => {
    expect(route(place("a", { asks: true }), [place(""), place("a", { asks: true })], "", false)).toEqual({ default: "other:a", menu: ["new", "other:a"], same: true });
  });

  it("labels: button, menu item, hint", () => {
    const r = routingOf({ goes: place("a", { asks: true }), places: [place("a", { asks: true }), place("b"), place("c"), place("")] }, REF.slug, name);
    expect(r.targets.map((t) => buttonLabel("Fix", t))).toEqual(["Fix in this thread", "Fix in Fix the resize race", "Fix in c", "Fix in new thread"]);
    expect(r.targets.map(menuLabel)).toEqual(["In this thread", "In Fix the resize race", "In c", "In a new thread"]);
    expect(r.targets.map(menuHint)).toEqual(["", "", "", `Clones ${REF.slug} first`]);
  });

  it("args: --thread for a thread, --new for a new one, neither for the daemon's choice", () => {
    const r = routingOf({ goes: place("a", { asks: true }), places: [place("a", { asks: true }), place("b"), place("")] }, "", name);
    expect([...r.targets, null].map((t) => prTaskArgs(REF, "checks", t))).toEqual([
      { repo: REF.slug, number: "145", kind: "checks", thread: "a" },
      { repo: REF.slug, number: "145", kind: "checks", thread: "b" },
      { repo: REF.slug, number: "145", kind: "checks", new: "true" },
      { repo: REF.slug, number: "145", kind: "checks" },
    ]);
  });
});

describe("taskVerb", () => {
  const detail = (o: { state?: string; author?: string; write?: boolean } = {}) => ({ viewerCanUpdate: o.write ?? true, pullRequest: { state: o.state ?? "open", author: o.author ?? "someone" } });
  const kinds: TaskKind[] = ["checks", "changes", "conversations", "conflicts", "behind", "review"];

  it("each kind's verb for a writer", () => {
    expect(kinds.map((k) => taskVerb(k, detail(), "me"))).toEqual(["Fix", "Address", "Address", "Resolve", "Update", "Review"]);
  });

  it.each([
    { name: "no task", task: null, d: detail(), want: null },
    { name: "merged", task: "checks", d: detail({ state: "merged" }), want: null },
    { name: "closed", task: "conflicts", d: detail({ state: "closed" }), want: null },
    { name: "closed review request", task: "review", d: detail({ state: "closed" }), want: null },
    { name: "read access: no push task", task: "checks", d: detail({ write: false }), want: null },
    { name: "read access: behind needs a push too", task: "behind", d: detail({ write: false }), want: null },
    { name: "read access: a review needs no push", task: "review", d: detail({ write: false }), want: "Review" },
    { name: "read access, the author: may push", task: "changes", d: detail({ write: false, author: "Me" }), want: "Address" },
  ] as const)("$name", ({ task, d, want }) => {
    expect(taskVerb(task, d, "me")).toBe(want);
  });
});
