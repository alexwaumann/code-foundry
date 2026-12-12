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

describe("focused replies in one conversation", () => {
  const anchors = new Map([["t-a", "u"], ["t-c", "u"]]);
  const prompt = (id: string, request = "u"): ThreadItemView => ({
    kind: "user", id, ordinal: 1, createdAtMs: 0, updatedAtMs: 0, parentToolUseId: "", streaming: false,
    text: "Continue request [" + request + "]\n[Focus]\nShorter please", composerText: "Shorter please", attachments: [],
  });
  const view = { expanded: new Set<string>() };
  const turn = (id: string) => [item(id, "user"), item(id + "a", "text"), item(id + "e", "turnEnd")];
  const log = rows(...turn("u"), ...turn("m"), ...turn("v"), ...turn("n"), ...turn("w"));

  it("collapses only scoped turns, with find and citation targets for every hidden reply", () => {
    const closed = buildEmberConversation(log, [prompt("v"), prompt("w")], parents, false, anchors, view);
    expect(closed.rows.map((r) => r.key)).toEqual(["u", "ua", "ember-result:t-a", "ember-result:t-c", "f:u", "m", "ma", "f:m", "n", "na", "f:n"]);
    expect(closed.rows[2]).toMatchObject({ discussion: { count: 2, expanded: false, requestId: "u" } });
    expect(closed.hidden.get("v")).toBe("u");
    expect(closed.hidden.get("wa")).toBe("u");
    expect(closed.rows).toHaveLength(closed.turnOf.length);
  });

  it("opens once at the selected card without duplicating keys or losing the original turn", () => {
    const open = buildEmberConversation(log, [prompt("v"), prompt("w")], parents, false, anchors, { ...view, focused: "u", preview: "t-c" });
    expect(open.rows[3]).toMatchObject({ taskId: "t-c", discussion: { count: 2, expanded: true } });
    expect(open.rows.slice(4, 10).map((r) => r.key)).toEqual(["v", "va", "f:v", "w", "wa", "f:w"]);
    expect(open.turnOf.slice(4, 10)).toEqual(["", "v", "v", "", "w", "w"]);
    expect(open.lastFocusedReply).toBe("wa");
    expect(new Set(open.rows.map((r) => r.key)).size).toBe(open.rows.length);
    const read = buildEmberConversation(log, [prompt("v"), prompt("w")], parents, false, anchors, { expanded: new Set(["u"]) });
    expect(read.rows.filter((r) => r.focusedReply)).toHaveLength(6);
    expect(read.lastFocusedReply).toBeUndefined();
  });

  it("recognizes the daemon's trimmed attachment-only header and ignores quoted markers", () => {
    const attachment = { ...prompt("v"), text: "Continue request [u]\n[Focus]", composerText: "Re · Release" };
    const quoted = { ...prompt("w"), text: "Continue request [u]\n[Focus]\nBody", composerText: "Continue request [u]\n[Focus]\nBody" };
    const { hidden } = buildEmberConversation(log, [attachment, quoted], parents, false, anchors, view);
    expect(hidden.get("v")).toBe("u");
    expect(hidden.has("w")).toBe(false);
  });

  it("keeps live, failed, mixed, unowned and regular one-shot continuations in place", () => {
    const fail = { kind: "turnEnd", id: "ve", isError: true, streaming: false } as ThreadItemView;
    const runs = [
      rows(...turn("u"), item("v", "user"), item("va", "text")),
      rows(...turn("u"), item("v", "user"), ...turn("m")),
      rows(...turn("u"), item("m", "user"), ...turn("v")),
    ];
    for (const run of runs) expect(buildEmberConversation(run, [prompt("v")], parents, false, anchors, view).hidden.size).toBe(0);
    const regular = { ...prompt("w"), text: "Continue request [u]\nShorter please" };
    for (const items of [[prompt("v"), fail], [prompt("v", "missing")], [regular], [prompt("v"), text("va", "[New](cf-task://t-d)")]]) {
      const all = new Map(parents).set("t-d", "");
      expect(buildEmberConversation(log, items, all, false, anchors, view).hidden.size).toBe(0);
    }
    expect(buildEmberConversation(log, [prompt("v")], parents, true, anchors, view).hidden.size).toBe(0);
  });
});
