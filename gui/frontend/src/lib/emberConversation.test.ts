import { describe, expect, it } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { buildEmberRows } from "./ember";
import { buildEmberConversation } from "./emberConversation";
import type { TimelineItem } from "./threadTimeline";

const parents = new Map([["t-a", ""], ["t-b", "t-a"], ["t-c", ""]]);
const link = "[Piece](cf-task://t-b)";
const text = (id: string, value: string): ThreadItemView => ({ kind: "text", id, ordinal: 1, createdAtMs: 0, updatedAtMs: 0, parentToolUseId: "", streaming: false, text: value });
const item = (id: string, kind: TimelineItem["kind"]): TimelineItem => ({ id, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false });
const rows = (...items: TimelineItem[]) => buildEmberRows(items, { self: "ember", working: true, fold: () => undefined, showWork: false });

describe("EmberConversation", () => {
  it("keeps linked and unmentioned results with their original request, even across later mentions", () => {
    const log = rows(item("u", "user"), item("a", "text"), item("e", "turnEnd"), item("v", "user"), item("b", "text"), item("f", "turnEnd"));
    const anchors = new Map([["t-c", "u"], ["t-a", "u"], ["gone", "v"]]);
    const { rows: list, turnOf } = buildEmberConversation(log, [text("b", link)], parents, false, anchors);
    expect(list.map((r) => r.key)).toEqual(["u", "a", "ember-result:t-c", "ember-result:t-a", "f:u", "v", "b", "f:v"]);
    expect(turnOf.slice(2, 4)).toEqual(["u", "u"]);
    const later = list[6];
    expect(later?.type === "text" && later.links?.get("t-b")).toEqual({ key: "ember-result:t-a" });
  });

  it("keeps live work visible and falls back to links when the prompt is unavailable", () => {
    const log = rows(item("u", "user"), item("a", "text"));
    const anchors = new Map([["t-c", "u"], ["t-a", "missing"]]);
    const { rows: list } = buildEmberConversation(log, [text("a", link)], parents, true, anchors);
    expect(list.map((r) => r.key)).toEqual(["u", "ember-result:t-c", "h:u", "a", "ember-result:t-a"]);
  });

  it("anchors a family once after every block of its reply and keeps distinct results in link order", () => {
    const log = rows(item("u", "user"), item("a", "text"), item("b", "text"), item("e", "turnEnd"));
    const { rows: list, turnOf } = buildEmberConversation(log, [text("a", link), text("b", "[Parent](cf-task://t-a)\n[Other](cf-task://t-c)")], parents, false);
    expect(list.map((r) => r.key)).toEqual(["u", "a", "b", "ember-result:t-a", "ember-result:t-c", "f:u"]);
    expect(turnOf).toEqual(["", "u", "u", "u", "u", "u"]);
    const last = list[2];
    expect(last?.type === "text" && last.links?.get("t-a")).toBe("here");
  });

  it("retains a linked orphan's own identity, including on a live turn without a gutter", () => {
    const log = rows(item("u", "user"), item("a", "text"));
    const { rows: list } = buildEmberConversation(log, [text("a", link)], new Map([["t-b", "t-missing"]]), false);
    expect(list.map((r) => r.key)).toEqual(["u", "h:u", "a", "ember-result:t-b"]);
  });

  it.each([{ streaming: true }, { parentToolUseId: "nested" }, { apiError: true as const }])("does not claim a task from %o", (patch) => {
    const log = rows(item("u", "user"), item("a", "text"));
    const { rows: list } = buildEmberConversation(log, [{ ...text("a", link), ...patch }], parents, false);
    expect(list.map((r) => r.key)).toEqual(["u", "h:u", "a"]);
  });
});
