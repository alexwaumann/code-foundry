import { describe, expect, it } from "vitest";
import { pickNextThread } from "./nextThread";
import type { ShellListOptions, ShellListThread } from "./shellSections";

/**
 * Which thread the window shows after the last thread open in a space closes
 * (docs/notes/next-thread-after-close.md). Threads come in creation order, oldest first; "A" is
 * the closing space.
 */

const t = (id: string, o: Partial<ShellListThread> = {}): ShellListThread => ({
  id,
  pinned: false,
  group: "idle",
  archivedAtMs: null,
  snoozedUntilMs: null,
  spaceId: "A",
  ...o,
});

const OPTS: ShellListOptions = { currentSpaceId: "A", needsScope: "all" };

const pick = (threads: ShellListThread[], closing: string[], anchor = closing[0] ?? "", opts: Partial<ShellListOptions> = {}) =>
  pickNextThread({ threads, opts: { ...OPTS, ...opts }, closing, anchor });

// The Active list of these, as drawn: pin, err, done-new, done-old, idle-1 (newest activity), idle-2, idle-3.
const ACTIVE = [
  t("idle-3", { lastActivityAtMs: 10 }),
  t("idle-2", { lastActivityAtMs: 20 }),
  t("idle-1", { lastActivityAtMs: 30 }),
  t("err", { group: "error", statusChangedAtMs: 1 }),
  t("pin", { pinned: true }),
];

describe("pickNextThread", () => {
  it.each([
    {
      name: "a Needs you thread first, the one that has waited longest",
      threads: [...ACTIVE, t("ask-new", { group: "prompt", statusChangedAtMs: 50 }), t("ask-old", { group: "prompt", statusChangedAtMs: 40 }), t("done", { group: "done", statusChangedAtMs: 60 })],
      closing: ["idle-2"],
      want: "ask-old",
    },
    {
      name: "an ask with no known time after the ones with one",
      threads: [...ACTIVE, t("ask-unknown", { group: "prompt" }), t("ask", { group: "prompt", statusChangedAtMs: 40 })],
      closing: ["idle-2"],
      want: "ask",
    },
    {
      name: "Needs you showing every space: another space's ask is skipped (no space switch)",
      threads: [...ACTIVE, t("ask-b", { group: "prompt", statusChangedAtMs: 1, spaceId: "B" }), t("ask-a", { group: "prompt", statusChangedAtMs: 9 })],
      closing: ["idle-2"],
      want: "ask-a",
    },
    {
      name: "only another space's ask: on to the next rule",
      threads: [...ACTIVE, t("ask-b", { group: "prompt", statusChangedAtMs: 1, spaceId: "B" })],
      closing: ["idle-2"],
      want: "idle-3",
    },
    {
      name: "a thread that calls without blocking (a nudge) is not Needs you",
      threads: [...ACTIVE, t("nudge", { group: "prompt", nudge: true, statusChangedAtMs: 1 })],
      closing: ["idle-1"],
      want: "idle-2",
    },
    {
      name: "a snoozed thread asking is skipped",
      threads: [...ACTIVE, t("ask-snoozed", { group: "prompt", statusChangedAtMs: 1, savedAtMs: 1 })],
      closing: ["idle-2"],
      want: "idle-3",
    },
    {
      name: "a child's ask is skipped (not in the sidebar)",
      threads: [...ACTIVE, t("child", { group: "prompt", statusChangedAtMs: 1, hidden: true })],
      closing: ["idle-2"],
      want: "idle-3",
    },
    {
      name: "the closed thread itself is never next, even when it waits",
      threads: [...ACTIVE, t("ask", { group: "prompt", statusChangedAtMs: 1 })],
      closing: ["ask"],
      want: "pin",
    },
    {
      name: "no ask: the newest unread finished turn",
      threads: [...ACTIVE, t("done-old", { group: "done", statusChangedAtMs: 5 }), t("done-new", { group: "done", statusChangedAtMs: 8 })],
      closing: ["idle-2"],
      want: "done-new",
    },
    {
      name: "a pinned unread finished turn counts",
      threads: [...ACTIVE, t("done-pinned", { group: "done", pinned: true, statusChangedAtMs: 5 })],
      closing: ["idle-2"],
      want: "done-pinned",
    },
    {
      name: "an unread finished turn in another space is skipped",
      threads: [...ACTIVE, t("done-b", { group: "done", statusChangedAtMs: 5, spaceId: "B" })],
      closing: ["idle-2"],
      want: "idle-3",
    },
    { name: "else the Active row below", threads: ACTIVE, closing: ["idle-1"], want: "idle-2" },
    { name: "the last row: the row above", threads: ACTIVE, closing: ["idle-3"], want: "idle-2" },
    { name: "the first row: the row below", threads: ACTIVE, closing: ["pin"], want: "err" },
    {
      name: "a Working thread is not in Active",
      threads: [...ACTIVE, t("busy", { group: "working" })],
      closing: ["idle-3"],
      want: "idle-2",
    },
    {
      name: "archived and snoozed rows are skipped",
      threads: [t("idle", { lastActivityAtMs: 1 }), t("gone", { archivedAtMs: 1 }), t("later", { snoozedUntilMs: Date.now() + 60_000 }), t("me", { lastActivityAtMs: 5 })],
      closing: ["me"],
      want: "idle",
    },
    {
      name: "another space's Active rows are not this space's",
      threads: [t("b", { spaceId: "B" }), t("me")],
      closing: ["me"],
      want: null,
    },
    {
      name: "a closed thread not in the sidebar (a child): the first Active row",
      threads: [...ACTIVE, t("child", { hidden: true })],
      closing: ["child"],
      want: "pin",
    },
    {
      name: "several put away at once: relative to the list once they are all gone",
      threads: ACTIVE,
      closing: ["idle-1", "idle-2"],
      anchor: "idle-1",
      want: "idle-3",
    },
    {
      name: "several put away, the anchor last: the row above the gap",
      threads: ACTIVE,
      closing: ["idle-2", "idle-3"],
      anchor: "idle-3",
      want: "idle-1",
    },
    { name: "nothing else: none (the composer shows)", threads: [t("me")], closing: ["me"], want: null },
  ])("$name", ({ threads, closing, anchor, want }) => {
    expect(pick(threads, closing, anchor)).toBe(want);
  });

  it("with Needs you showing this space only, the same set", () => {
    const threads = [...ACTIVE, t("ask-b", { group: "prompt", statusChangedAtMs: 1, spaceId: "B" }), t("ask-a", { group: "prompt", statusChangedAtMs: 9 })];
    expect(pick(threads, ["idle-2"], "idle-2", { needsScope: "space" })).toBe("ask-a");
  });

  it("reads the list whole, whatever the sidebar has collapsed", () => {
    expect(pick(ACTIVE, ["idle-1"], "idle-1", { activeCollapsed: true, needsCollapsed: true })).toBe("idle-2");
  });
});
