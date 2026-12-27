import { describe, expect, it } from "vitest";
import { citeChipLabel, citeLink, parseCiteLink } from "@/lib/citation";
import { messageQuote, quotedRequest, REPLY_QUOTE_MAX, workQuote } from "./emberReply";

/** Reply (EmberReply): a message, a result card or a request as the quote a selection makes. */

describe("messageQuote", () => {
  it.each<[string, string, string | null]>([
    ["the whole of a short message, trimmed", "  Leave wails for now.\n", "Leave wails for now."],
    ["no words: no quote", " \n ", null],
    ["a long one is cut at a space", "word ".repeat(200), ("word ".repeat(80)).trimEnd()],
    ["a long one with no space early enough is cut at the limit", "x".repeat(REPLY_QUOTE_MAX + 50), "x".repeat(REPLY_QUOTE_MAX)],
  ])("%s", (_, plain, text) => {
    expect(messageQuote("s-ember", "m-1", plain)?.text ?? null).toBe(text);
  });

  it("names the message's item and keeps what follows a cut as context", () => {
    const q = messageQuote("s-ember", "m-1", "word ".repeat(200));
    expect(q).toMatchObject({ threadId: "s-ember", itemId: "m-1", comment: "", start: 0, prefix: "" });
    expect(q?.suffix.length).toBeGreaterThan(0);
  });
});

describe("workQuote", () => {
  it.each<[string, "task" | "request", string, string]>([
    ["a task: its title, then its id", "task", "Add release notes for 0.20", "Add release notes for 0.20 (task t-1)"],
    ["a request", "request", "Release notes and Wails", "Release notes and Wails (request t-1)"],
    ["no title: the id alone", "task", " ", "t-1 (task t-1)"],
  ])("%s", (_, kind, title, text) => {
    expect(workQuote("s-ember", "a-1", { kind, id: "t-1", title }).text).toBe(text);
  });

  it("travels as a citation link that reads back, its chip naming the title", () => {
    const q = workQuote("s-ember", "a-1", { kind: "task", id: "t-1a2b", title: "Bump wails to v3.1" });
    expect(parseCiteLink(citeLink(q))).toEqual(q);
    expect(citeChipLabel(q)).toMatch(/^Bump wails to v3\.1/);
  });
});

describe("quotedRequest", () => {
  const requests = [{ id: "r-1", taskIds: ["t-parent"] }, { id: "r-2", taskIds: ["t-other"] }];
  const parents = new Map([["t-parent", ""], ["t-child", "t-parent"], ["t-other", ""], ["t-loose", ""]]);
  const work = (kind: "task" | "request", id: string, thread = "s-ember") => workQuote(thread, "a-1", { kind, id, title: "Title" });
  it.each<[string, Pick<ReturnType<typeof work>, "threadId" | "text">[], string | null]>([
    ["no quote: none", [], null],
    ["a quoted request", [work("request", "r-2")], "r-2"],
    ["a quoted task: its request", [work("task", "t-parent")], "r-1"],
    ["a quoted subtask: its parent's request", [work("task", "t-child")], "r-1"],
    ["a task in no request: none", [work("task", "t-loose")], null],
    ["a request the board does not have: none", [work("request", "r-gone")], null],
    ["a message quote: none", [messageQuote("s-ember", "m-1", "Ship it (task t-parent) soon") ?? work("task", "x")], null],
    ["another thread's quote: none", [work("task", "t-parent", "s-other")], null],
    ["the first that belongs to one wins", [work("task", "t-loose"), work("task", "t-other"), work("request", "r-1")], "r-2"],
  ])("%s", (_, cites, want) => {
    expect(quotedRequest("s-ember", cites, requests, parents)).toBe(want);
  });
});
