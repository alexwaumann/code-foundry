import { describe, expect, it } from "vitest";
import { isUnread, needsBySpace, unreadBySpace, type ShellListThread } from "./shellSections";
import { ASK, CALL, DONE } from "@/test/needs";

/**
 * The unread set (a turn that finished unseen, a call that does not block) behind the space tabs'
 * mark and thread.next done. The rows are the list keys' reading of a thread (stores/context.ts):
 * a thread whose transcript is gone has group "error" there, whatever status it kept.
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

describe("isUnread", () => {
  it.each<[string, Partial<ShellListThread>, boolean]>([
    ["a finished turn not seen", { ...DONE }, true],
    ["a finished turn, pinned", { ...DONE, pinned: true }, true],
    ["a call that does not block (a woken snooze, a notification)", { ...CALL }, true],
    ["a blocked ask (Needs you's, not unread)", { ...ASK }, false],
    // Snoozed, saved or archived, a thread needs nothing as the daemon says it: its group alone is not read.
    ["a finished turn, snoozed", { group: "done", snoozedUntilMs: 9 }, false],
    ["a finished turn, saved for later", { group: "done", savedAtMs: 9 }, false],
    ["a nudge, saved for later", { group: "prompt", savedAtMs: 9 }, false],
    ["a finished turn, archived", { group: "done", archivedAtMs: 9 }, false],
    ["a finished turn another thread started (hidden)", { ...DONE, hidden: true }, false],
    ["a thread whose transcript is gone (an error row)", { group: "error" }, false],
    ["working", { group: "working" }, false],
    ["idle", { group: "idle" }, false],
  ])("%s: %s", (_name, o, want) => {
    expect(isUnread(t("x", o))).toBe(want);
  });
});

describe("unreadBySpace", () => {
  it("counts each space's unread threads, apart from its blocked asks", () => {
    const threads = [
      t("done-a", { ...DONE }),
      t("ask-b", { ...ASK, spaceId: "B" }),
      t("done-b", { ...DONE, spaceId: "B" }),
      t("nudge-b", { ...CALL, spaceId: "B" }),
      t("ask-c", { ...ASK, spaceId: "C" }),
      t("done-d", { group: "done", spaceId: "D", archivedAtMs: 1 }),
      t("idle-e", { spaceId: "E" }),
    ];
    expect(unreadBySpace(threads)).toEqual({ A: 1, B: 2 });
    // The blocked asks are the count's, never the mark's.
    expect(needsBySpace(threads)).toEqual({ B: 1, C: 1 });
  });
});
