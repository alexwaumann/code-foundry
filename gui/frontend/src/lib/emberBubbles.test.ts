import { describe, expect, it } from "vitest";
import { bubbleLayout, speakerOf } from "./emberBubbles";
import type { ConversationRow } from "./emberConversation";

/** Chat bubbles' grouping (EmberTimeline): who speaks, where a group starts and ends, and where a time shows. */

const MIN = 60_000;
type Spec = [kind: "you" | "steer" | "ember" | "from" | "live" | "result" | "html" | "restart" | "system", key: string, min?: number];

function rows(spec: readonly Spec[]): { rows: ConversationRow[]; times: Map<string, number | null> } {
  const times = new Map<string, number | null>();
  const out = spec.map(([kind, key, min]) => {
    if (min !== undefined) times.set(key, min * MIN);
    switch (kind) {
      case "you":
        return { type: "user", key, id: key };
      case "steer":
        return { type: "steer", key, id: key };
      case "from":
        return { type: "user", key, id: key, from: "s-other" };
      case "ember":
        return { type: "text", key, id: key };
      case "live":
        return { type: "live", key, tasks: [] };
      case "result":
        return { type: "result", key, taskId: key };
      case "html":
        return { type: "html", key, id: key, page: "" };
      case "restart":
        return { type: "restart", key, atMs: null };
      case "system":
        return { type: "system", key, id: key };
    }
  }) as ConversationRow[];
  return { rows: out, times };
}

/** Each message as "key:start/tail/time" ("S" start, "T" tail, the minute shown or "-"). */
function layout(spec: readonly Spec[]): string[] {
  const { rows: r, times } = rows(spec);
  const l = bubbleLayout(r, times);
  return [...l].map(([key, b]) => `${key}:${b.start ? "S" : ""}${b.tail ? "T" : ""}:${b.time === null ? "-" : String(b.time / MIN)}`);
}

describe("speakerOf", () => {
  it.each<[string, Spec[0], "you" | "ember" | null]>([
    ["a prompt is the user's", "you", "you"],
    ["a steer is the user's", "steer", "you"],
    ["a reply is Ember's", "ember", "ember"],
    ["another thread's message is no bubble", "from", null],
    ["a live line is no message", "live", null],
  ])("%s", (_, kind, who) => {
    const [row] = rows([[kind, "k"]]).rows;
    expect(row && speakerOf(row)).toBe(who);
  });
});

describe("bubbleLayout", () => {
  it.each<[string, Spec[], string[]]>([
    ["one message: a group of one under its time", [["you", "u", 0]], ["u:ST:0"]],
    ["a prompt and its reply: two groups, one time", [["you", "u", 0], ["ember", "a", 1]], ["u:ST:0", "a:ST:-"]],
    [
      "messages sent together sit together; only the last has the tail",
      [["you", "u", 0], ["steer", "s", 1], ["ember", "a", 2], ["ember", "b", 3]],
      ["u:S:0", "s:T:-", "a:S:-", "b:T:-"],
    ],
    [
      "five minutes or more apart: a new group under its own time",
      [["you", "u", 0], ["ember", "a", 1], ["ember", "b", 6], ["you", "v", 10], ["you", "w", 15]],
      ["u:ST:0", "a:ST:-", "b:ST:6", "v:ST:-", "w:ST:15"],
    ],
    [
      "just under five minutes stays in the group",
      [["ember", "a", 0], ["ember", "b", 4.99]],
      ["a:S:0", "b:T:-"],
    ],
    [
      "a reply's live line, cards and page stay in its group",
      [["ember", "a", 0], ["live", "l"], ["result", "r"], ["html", "h"], ["ember", "b", 1]],
      ["a:S:0", "b:T:-"],
    ],
    [
      "another thread's message, a restart or a system note ends the group",
      [["ember", "a", 0], ["from", "f", 1], ["ember", "b", 1], ["restart", "x"], ["ember", "c", 2], ["system", "n"], ["ember", "d", 2]],
      ["a:ST:0", "b:ST:-", "c:ST:-", "d:ST:-"],
    ],
    [
      "a message with no time never splits and never shows one",
      [["you", "u", 0], ["you", "v"], ["you", "w", 3]],
      ["u:S:0", "v::-", "w:T:-"],
    ],
    ["the first message with no time shows none", [["ember", "a"], ["ember", "b", 0]], ["a:S:-", "b:T:-"]],
  ])("%s", (_, spec, want) => {
    expect(layout(spec)).toEqual(want);
  });
});
