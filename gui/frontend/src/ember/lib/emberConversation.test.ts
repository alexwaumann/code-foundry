import { describe, expect, it } from "vitest";
import type { EmberTaskView } from "@/ember/api/ember";
import type { ThreadItemView } from "@/api/thread";
import { buildEmberRows } from "./ember";
import { buildEmberConversation, finishedTimes, type ConversationRow } from "./emberConversation";
import type { TimelineItem } from "@/lib/threadTimeline";

const parents = new Map([["t-a", ""], ["t-b", "t-a"], ["t-c", ""]]);
const link = "[Piece](cf-task://t-b)";
const text = (id: string, value: string, at = 0): ThreadItemView => ({ kind: "text", id, ordinal: 1, createdAtMs: at, updatedAtMs: at, parentToolUseId: "", streaming: false, text: value });
const item = (id: string, kind: TimelineItem["kind"]): TimelineItem => ({ id, kind, name: "", parentToolUseId: "", toolUseId: "", toolStatus: "", requestState: "", streaming: false });
const rows = (...items: TimelineItem[]) => buildEmberRows(items, { self: "ember", working: true });
const turn = (id: string) => [item(id, "user"), item(id + "a", "text"), item(id + "e", "turnEnd")];
const linkOf = (row: ConversationRow | undefined, id: string) => (row?.type === "text" ? row.links?.get(id) : undefined);
const live = (key: string, ...tasks: [string, boolean][]) => ({ type: "live", key: "ember-live:" + key, tasks: tasks.map(([id, card]) => ({ id, card })) });

describe("results show up where they arrive", () => {
  const log = rows(...turn("u"), ...turn("v"), ...turn("w"), ...turn("x"));
  const A = "[A](cf-task://t-a)";
  const C = "[C](cf-task://t-c)";
  type Case = {
    name: string;
    replies: Record<string, [string, number]>;
    finished?: [string, number][];
    anchors?: [string, string][];
    keys: string[];
    links?: [string, string, unknown][];
  };
  const cases: Case[] = [
    {
      name: "a started task is one live line under the reply that starts it",
      replies: { ua: [A, 1] },
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "x", "xa"],
      links: [["ua", "t-a", "here"]],
    },
    {
      name: "the card comes with the first reply naming it after it finished, and the live line points down to it",
      replies: { ua: [A, 1], wa: ["Done.\n" + A, 30] },
      finished: [["t-a", 20]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "ember-result:t-a", "x", "xa"],
      links: [["wa", "t-a", "here"]],
    },
    {
      name: "a mention while it works points up to the live line",
      replies: { ua: [A, 1], va: [A, 10] },
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "x", "xa"],
      links: [["va", "t-a", { key: "ember-live:u", below: false }]],
    },
    {
      name: "once delivered, every other mention points to the card (a passing later one never moves it)",
      replies: { ua: [A, 1], va: [A, 10], wa: [A, 30], xa: [A, 40] },
      finished: [["t-a", 20]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "ember-result:t-a", "x", "xa"],
      links: [["va", "t-a", { key: "ember-result:t-a", below: true }], ["xa", "t-a", { key: "ember-result:t-a", below: false }]],
    },
    {
      name: "finished with no reply naming it yet: only the live line, which says it has no card",
      replies: { ua: [A, 1], va: ["Something else", 30] },
      finished: [["t-a", 20]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "x", "xa"],
    },
    {
      name: "reopened and finished again: the later delivering reply takes the card",
      replies: { ua: [A, 1], va: [A, 10], xa: [A, 50] },
      finished: [["t-a", 45]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "x", "xa", "ember-result:t-a"],
      links: [["va", "t-a", { key: "ember-result:t-a", below: true }]],
    },
    {
      name: "a subtask's link counts for its family",
      replies: { ua: [link, 1], va: [link, 30] },
      finished: [["t-a", 20]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "ember-result:t-a", "w", "wa", "x", "xa"],
      links: [["va", "t-b", "here"]],
    },
    {
      name: "a reply naming a task that had already finished (a recall) starts and delivers it: the card alone",
      replies: { va: [A, 30] },
      finished: [["t-a", 20]],
      keys: ["u", "ua", "v", "va", "ember-result:t-a", "w", "wa", "x", "xa"],
    },
    {
      name: "a request's families start under its own reply even when it names none",
      replies: { wa: [A, 30] },
      anchors: [["t-c", "u"], ["t-a", "u"]],
      finished: [["t-a", 20]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "ember-result:t-a", "x", "xa"],
    },
    {
      name: "a reply naming several tasks lines them up in its own order, delivered or not",
      replies: { ua: [C + "\n" + A, 1], wa: [A + "\n" + C, 30] },
      finished: [["t-a", 20], ["t-c", 25]],
      keys: ["u", "ua", "ember-live:u", "v", "va", "w", "wa", "ember-result:t-c", "ember-result:t-a", "x", "xa"],
    },
    {
      name: "a task off the board stays a pointer: no line, no card",
      replies: { ua: ["[Gone](cf-task://t-ffffffff)", 1] },
      keys: ["u", "ua", "v", "va", "w", "wa", "x", "xa"],
    },
    {
      name: "a request anchored to a prompt that is not loaded falls back to the first link",
      replies: { va: [A, 10] },
      anchors: [["t-a", "missing"]],
      keys: ["u", "ua", "v", "va", "ember-live:v", "w", "wa", "x", "xa"],
    },
  ];
  it.each(cases)("$name", ({ replies, finished = [], anchors = [], keys, links = [] }) => {
    const items = Object.entries(replies).map(([id, [value, at]]) => text(id, value, at));
    const chat = buildEmberConversation(log, items, parents, new Map(anchors), new Map(finished));
    expect(chat.rows.map((r) => r.key)).toEqual(keys);
    expect(chat.turnOf).toHaveLength(chat.rows.length);
    expect(new Set(keys).size).toBe(keys.length);
    for (const [row, id, want] of links) expect(linkOf(chat.rows.find((r) => r.key === row), id)).toEqual(want);
  });

  it("marks which live lines have their card in the chat", () => {
    const items = [text("ua", A + "\n" + C, 1), text("wa", A, 30)];
    const chat = buildEmberConversation(log, items, parents, new Map(), new Map([["t-a", 20]]));
    expect(chat.rows.find((r) => r.type === "live")).toEqual(live("u", ["t-a", true], ["t-c", false]));
  });

  it("keeps one live line per turn when a request and a link start work in the same reply", () => {
    const chat = buildEmberConversation(log, [text("ua", C, 1)], parents, new Map([["t-a", "u"]]));
    expect(chat.rows.filter((r) => r.type === "live")).toEqual([live("u", ["t-a", false], ["t-c", false])]);
  });

  it("puts a live turn's lines and cards after its rows until its gutter comes", () => {
    const open = rows(...turn("u"), item("v", "user"), item("va", "text"));
    const chat = buildEmberConversation(open, [text("va", A, 30)], parents, new Map([["t-c", "v"]]), new Map([["t-a", 20]]));
    expect(chat.rows.map((r) => r.key)).toEqual(["u", "ua", "v", "va", "ember-live:v", "ember-result:t-a"]);
    expect(chat.turnOf.slice(-2)).toEqual(["v", "v"]);
  });

  it.each([{ streaming: true }, { parentToolUseId: "nested" }, { apiError: true as const }])("does not claim a task from %o", (patch) => {
    const log = rows(item("u", "user"), item("a", "text"));
    const { rows: list } = buildEmberConversation(log, [{ ...text("a", link), ...patch }], parents);
    expect(list.map((r) => r.key)).toEqual(["u", "a"]);
  });

  it("keeps the turn's reply copy on its first text block", () => {
    const log = rows(item("u", "user"), item("a", "text"), item("b", "text"), item("e", "turnEnd"));
    const { rows: list } = buildEmberConversation(log, [text("a", link), text("b", A)], parents);
    expect(list.map((r) => r.key)).toEqual(["u", "a", "b", "ember-live:u"]);
    expect(list[1]).toMatchObject({ answer: "a\nb" });
    expect(list[2]).toMatchObject({ answer: "" });
  });
});

describe("finishedTimes", () => {
  const task = (patch: Partial<EmberTaskView>): EmberTaskView => ({
    id: "t-1", title: "", detail: "", state: "doing", parentId: "", threadId: "", outcome: "", branch: "", position: 0,
    createdAtMs: 1, updatedAtMs: 5, doneAtMs: null, thread: null, picture: null, ...patch,
  });
  it.each([
    ["done", { state: "done", doneAtMs: 9 }, 9],
    ["cancelled", { state: "cancelled", doneAtMs: 7 }, 7],
    ["blocked, from its last change", { state: "blocked" }, 5],
    ["done with no time: delivered by the first reply naming it", { state: "done", updatedAtMs: null }, 0],
    ["in progress", { state: "doing" }, undefined],
    ["a subtask", { state: "done", doneAtMs: 9, parentId: "t-0" }, undefined],
  ] as const)("%s", (_, patch, want) => {
    expect(finishedTimes([task(patch)]).get("t-1")).toBe(want);
  });
});

describe("focused replies in one conversation", () => {
  const anchors = new Map([["t-a", "u"], ["t-c", "u"]]);
  const prompt = (id: string, request = "u"): Extract<ThreadItemView, { kind: "user" }> => ({
    kind: "user", id, ordinal: 1, createdAtMs: 0, updatedAtMs: 0, parentToolUseId: "", streaming: false,
    text: "Continue request [" + request + "]\n[Focus]\nShorter please", composerText: "Shorter please", attachments: [],
  });
  const log = rows(...turn("u"), ...turn("m"), ...turn("v"), ...turn("n"), ...turn("w"));

  it("keeps both sides of interleaved Focus exchanges visible at their original keys", () => {
    const chat = buildEmberConversation(log, [prompt("v"), prompt("w")], parents, anchors);
    expect(chat.rows.map((r) => r.key)).toEqual(["u", "ua", "ember-live:u", "m", "ma", "v", "va", "n", "na", "w", "wa"]);
    expect(chat.rows[0]).toMatchObject({ request: true });
    expect(chat.rows.flatMap((r) => "focusId" in r ? [[r.key, r.focusId]] : [])).toEqual([["v", "u"], ["va", "u"], ["w", "u"], ["wa", "u"]]);
    expect(chat.turnOf).toEqual(["", "u", "u", "", "m", "", "v", "", "n", "", "w"]);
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
    const open = rows(...turn("u"), item("v", "user"), item("va", "text"));
    const chat = buildEmberConversation(open, [prompt("v")], parents, anchors);
    expect(chat.rows.slice(-2)).toMatchObject([{ key: "v", focusId: "u" }, { key: "va", focusId: "u" }]);
    expect(chat.since).toBe("v");
    const fail = { kind: "turnEnd", id: "ve", isError: true, streaming: false } as ThreadItemView;
    const all = new Map(parents).set("t-d", "");
    const failed = buildEmberConversation(log, [prompt("v", "missing"), fail, prompt("w"), text("wa", "[New](cf-task://t-d)")], all, anchors);
    expect(failed.rows.slice(5, 8)).toMatchObject([{ key: "v", focusId: "missing" }, { key: "va", focusId: "missing" }, { type: "failure" }]);
    expect(failed.rows.slice(-3)).toMatchObject([{ key: "w" }, { key: "wa" }, { key: "ember-live:w" }]);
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
