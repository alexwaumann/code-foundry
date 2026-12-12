import { describe, expect, it } from "vitest";
import type { ThreadItemView } from "@/api/thread";
import { buildEmberRows } from "./ember";
import { buildEmberConversation } from "./emberConversation";
import type { TimelineItem } from "./threadTimeline";

const parents = new Map([["t-a", ""], ["t-b", "t-a"], ["t-c", ""]]);
const link = "[Piece](cf-task://t-b)";
const text = (id: string, value: string): ThreadItemView => ({ kind: "text", id, ordinal: 1, createdAtMs: 0, updatedAtMs: 0, parentToolUseId: "", streaming: false, text: value });
const item = (id: string, kind: TimelineItem["kind"]): TimelineItem => ({ id, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false });
const rows = (...items: TimelineItem[]) => buildEmberRows(items, { self: "ember", working: true });

describe("EmberConversation", () => {
  it("keeps linked and unmentioned results with their original request, even across later mentions", () => {
    const log = rows(item("u", "user"), item("a", "text"), item("e", "turnEnd"), item("v", "user"), item("b", "text"), item("f", "turnEnd"));
    const anchors = new Map([["t-c", "u"], ["t-a", "u"], ["gone", "v"]]);
    const { rows: list, turnOf } = buildEmberConversation(log, [text("b", link)], parents, anchors);
    expect(list.map((r) => r.key)).toEqual(["u", "a", "ember-result:t-c", "ember-result:t-a", "v", "b"]);
    expect(turnOf.slice(2, 4)).toEqual(["u", "u"]);
    const later = list[5];
    expect(later?.type === "text" && later.links?.get("t-b")).toEqual({ key: "ember-result:t-a" });
  });

  it("keeps live work visible and falls back to links when the prompt is unavailable", () => {
    const log = rows(item("u", "user"), item("a", "text"));
    const anchors = new Map([["t-c", "u"], ["t-a", "missing"]]);
    const { rows: list } = buildEmberConversation(log, [text("a", link)], parents, anchors);
    expect(list.map((r) => r.key)).toEqual(["u", "ember-result:t-c", "a", "ember-result:t-a"]);
  });

  it("anchors a family once after every block of its reply and keeps distinct results in link order", () => {
    const log = rows(item("u", "user"), item("a", "text"), item("b", "text"), item("e", "turnEnd"));
    const { rows: list, turnOf } = buildEmberConversation(log, [text("a", link), text("b", "[Parent](cf-task://t-a)\n[Other](cf-task://t-c)")], parents);
    expect(list.map((r) => r.key)).toEqual(["u", "a", "b", "ember-result:t-a", "ember-result:t-c"]);
    expect(turnOf).toEqual(["", "u", "u", "u", "u"]);
    expect(list[1]).toMatchObject({ answer: "a\nb" });
    expect(list[2]).toMatchObject({ answer: "" });
    const last = list[2];
    expect(last?.type === "text" && last.links?.get("t-a")).toBe("here");
  });

  it("retains a linked orphan's own identity, including on a live turn without a gutter", () => {
    const log = rows(item("u", "user"), item("a", "text"));
    const { rows: list } = buildEmberConversation(log, [text("a", link)], new Map([["t-b", "t-missing"]]));
    expect(list.map((r) => r.key)).toEqual(["u", "a", "ember-result:t-b"]);
  });

  it.each([{ streaming: true }, { parentToolUseId: "nested" }, { apiError: true as const }])("does not claim a task from %o", (patch) => {
    const log = rows(item("u", "user"), item("a", "text"));
    const { rows: list } = buildEmberConversation(log, [{ ...text("a", link), ...patch }], parents);
    expect(list.map((r) => r.key)).toEqual(["u", "a"]);
  });
});

describe("focused replies in one conversation", () => {
  const anchors = new Map([["t-a", "u"], ["t-c", "u"]]);
  const prompt = (id: string, request = "u"): Extract<ThreadItemView, { kind: "user" }> => ({
    kind: "user", id, ordinal: 1, createdAtMs: 0, updatedAtMs: 0, parentToolUseId: "", streaming: false,
    text: "Continue request [" + request + "]\n[Focus]\nShorter please", composerText: "Shorter please", attachments: [],
  });
  const turn = (id: string) => [item(id, "user"), item(id + "a", "text"), item(id + "e", "turnEnd")];
  const log = rows(...turn("u"), ...turn("m"), ...turn("v"), ...turn("n"), ...turn("w"));

  it("keeps both sides of interleaved Focus exchanges visible at their original keys", () => {
    const chat = buildEmberConversation(log, [prompt("v"), prompt("w")], parents, anchors);
    expect(chat.rows.map((r) => r.key)).toEqual(["u", "ua", "ember-result:t-a", "ember-result:t-c", "m", "ma", "v", "va", "n", "na", "w", "wa"]);
    expect(chat.rows[0]).toMatchObject({ request: true });
    expect(chat.rows.flatMap((r) => "focusId" in r ? [[r.key, r.focusId]] : [])).toEqual([["v", "u"], ["va", "u"], ["w", "u"], ["wa", "u"]]);
    expect(chat.turnOf).toEqual(["", "u", "u", "u", "", "m", "", "v", "", "n", "", "w"]);
    expect(new Set(chat.rows.map((r) => r.key)).size).toBe(chat.rows.length);
  });

  it("recognizes the trimmed attachment-only header and ignores quoted markers and regular continuations", () => {
    const attachment = { ...prompt("v"), text: "Continue request [u]\n[Focus]", composerText: "Re · Release" };
    const quoted = { ...prompt("w"), text: "Continue request [u]\n[Focus]\nBody", composerText: "Continue request [u]\n[Focus]\nBody" };
    const regular = { ...prompt("m"), text: "Continue request [u]\nShorter please" };
    const chat = buildEmberConversation(log, [attachment, quoted, regular], parents, anchors);
    expect(chat.rows.filter((r) => "focusId" in r).map((r) => r.key)).toEqual(["v", "va"]);
  });

  it("keeps live and failed turns, missing requests and new deliverables in place", () => {
    const live = rows(...turn("u"), item("v", "user"), item("va", "text"));
    const chat = buildEmberConversation(live, [prompt("v")], parents, anchors);
    expect(chat.rows.slice(-2)).toMatchObject([{ key: "v", focusId: "u" }, { key: "va", focusId: "u" }]);
    expect(chat.since).toBe("v");
    const fail = { kind: "turnEnd", id: "ve", isError: true, streaming: false } as ThreadItemView;
    const all = new Map(parents).set("t-d", "");
    const failed = buildEmberConversation(log, [prompt("v", "missing"), fail, prompt("w"), text("wa", "[New](cf-task://t-d)")], all, anchors);
    expect(failed.rows.slice(6, 9)).toMatchObject([{ key: "v", focusId: "missing" }, { key: "va", focusId: "missing" }, { type: "failure" }]);
    expect(failed.rows.slice(-3)).toMatchObject([{ key: "w" }, { key: "wa" }, { taskId: "t-d" }]);
  });

  it.each(["unsent", "read", "queued"] as const)("labels a %s Focus steer and only redirects the reply when read", (delivery) => {
    const steer = { ...item("v", "user"), delivery };
    const timeline = rows(item("u", "user"), item("a", "text"), steer, item("b", "text"));
    const chat = buildEmberConversation(timeline, [{ ...prompt("v"), delivery }], parents);
    expect(chat.rows.find((r) => r.key === "v")).toMatchObject({ focusId: "u" });
    const reply = chat.rows.find((r) => r.key === "b");
    expect(reply && "focusId" in reply ? reply.focusId : undefined).toBe(delivery === "read" ? "u" : undefined);
  });
});
