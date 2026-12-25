import { describe, expect, it } from "vitest";
import { isUnread, needsBySpace, unreadBySpace, type ShellListThread } from "./shellSections";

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
    ["a finished turn not seen", { group: "done" }, true],
    ["a finished turn, pinned", { group: "done", pinned: true }, true],
    ["a call that does not block (a woken snooze, a notification)", { group: "prompt", nudge: true }, true],
    ["a blocked ask (Needs you's, not unread)", { group: "prompt" }, false],
    ["a finished turn, snoozed", { group: "done", snoozedUntilMs: 9 }, false],
    ["a finished turn, saved for later", { group: "done", savedAtMs: 9 }, false],
    ["a nudge, saved for later", { group: "prompt", nudge: true, savedAtMs: 9 }, false],
    ["a finished turn, archived", { group: "done", archivedAtMs: 9 }, false],
    ["a finished turn another thread started (hidden)", { group: "done", hidden: true }, false],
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
      t("done-a", { group: "done" }),
      t("ask-b", { group: "prompt", spaceId: "B" }),
      t("done-b", { group: "done", spaceId: "B" }),
      t("nudge-b", { group: "prompt", nudge: true, spaceId: "B" }),
      t("ask-c", { group: "prompt", spaceId: "C" }),
      t("done-d", { group: "done", spaceId: "D", archivedAtMs: 1 }),
      t("idle-e", { spaceId: "E" }),
    ];
    expect(unreadBySpace(threads)).toEqual({ A: 1, B: 2 });
    // The blocked asks are the count's, never the mark's.
    expect(needsBySpace(threads)).toEqual({ B: 1, C: 1 });
  });
});
