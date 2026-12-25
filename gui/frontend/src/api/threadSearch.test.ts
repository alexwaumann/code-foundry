import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadSearchResult, TranscriptItem, TranscriptMessage } from "@/pagelib/operations";
import type { DaemonConnection } from "./endpoint";
import { FailedRead } from "./pageFailure";
import { codePointRanges, PROMPT_PAGE, readHitItem, readLastReply, readPromptBefore, searchThreads, toSearchResultView } from "./threadSearch";

const readMock = vi.hoisted(() => vi.fn());
vi.mock("./reads", async (orig) => ({ ...(await orig<typeof import("./reads")>()), read: readMock }));

describe("codePointRanges", () => {
  it("shifts every range after an astral character by one UTF-16 unit per character", () => {
    // "🔥 fix the 🐛 bug": code points fix=2..5, bug=12..15; UTF-16 fix=3..6, bug=14..17.
    const text = "🔥 fix the 🐛 bug";
    const r = codePointRanges(text, [
      { start: 2, end: 5 },
      { start: 12, end: 15 },
    ]);
    expect(r).toEqual([
      { start: 3, end: 6 },
      { start: 14, end: 17 },
    ]);
    expect(r.map((x) => text.slice(x.start, x.end))).toEqual(["fix", "bug"]);
  });

  it("covers a match that is itself an emoji, keeps BMP text as it is, clamps past the end and drops empty ranges", () => {
    expect(codePointRanges("a🐛b", [{ start: 1, end: 2 }])).toEqual([{ start: 1, end: 3 }]);
    expect(codePointRanges("héllo", [{ start: 1, end: 3 }])).toEqual([{ start: 1, end: 3 }]);
    expect(codePointRanges("abc", [{ start: 1, end: 9 }])).toEqual([{ start: 1, end: 3 }]);
    expect(codePointRanges("abc", [{ start: 2, end: 2 }])).toEqual([]);
  });
});

describe("toSearchResultView", () => {
  it("maps names, groups and hits, converting every range to UTF-16", () => {
    const res: ThreadSearchResult = {
      threads: { items: [{ threadId: "s-1", name: "🚀 Ship login", ranges: [{ start: 2, end: 6 }], archived: true, lastActivityAt: new Date(1_000).toISOString() }], more: false, total: 1 },
      groups: {
        items: [
          {
            threadId: "s-2",
            threadName: "Fix login",
            total: 4,
            more: true,
            items: [{ itemId: "i-9", ordinal: 9, speaker: "question", createdAt: new Date(2_000).toISOString(), snippet: "…🌟 login works", ranges: [{ start: 3, end: 8 }] }],
          },
        ],
        more: false,
        total: 1,
        hitCount: 4,
      },
      caseSensitive: true,
      partial: true,
    };
    const v = toSearchResultView("login", res);
    expect(v).toEqual({
      query: "login",
      threads: [{ threadId: "s-1", name: "🚀 Ship login", ranges: [{ start: 3, end: 7 }], archived: true, lastActivityMs: 1_000 }],
      groups: [
        {
          threadId: "s-2",
          threadName: "Fix login",
          archived: false,
          totalHits: 4,
          hits: [{ threadId: "s-2", itemId: "i-9", ordinal: 9, speaker: "question", createdAtMs: 2_000, snippet: "…🌟 login works", ranges: [{ start: 4, end: 9 }] }],
        },
      ],
      caseSensitive: true,
      namesOnly: false,
      totalHits: 4,
      totalThreads: 1,
      truncated: true,
    });
    expect(v.threads[0]?.name.slice(3, 7)).toBe("Ship");
    expect(v.groups[0]?.hits[0]?.snippet.slice(4, 9)).toBe("login");
  });

  it("a hit without a speaker is Claude's", () => {
    const v = toSearchResultView("x", {
      threads: { items: [], more: false, total: 0 },
      groups: { items: [{ threadId: "s", total: 1, more: false, items: [{ itemId: "i", ordinal: 1, snippet: "x", ranges: [] }] }], more: false, total: 1, hitCount: 1 },
    });
    expect(v.groups[0]?.hits[0]?.speaker).toBe("assistant");
  });
});

const conn = {} as DaemonConnection;
const page = (items: TranscriptItem[], before?: string) => ({ items, ...(before ? { before } : {}), etag: "e" });
const user = (id: string, ordinal: number, text: string, more: Partial<TranscriptMessage> = {}): TranscriptItem => ({ id, kind: "user-message", ordinal, text, message: { origin: "user", attachments: [], ...more } });
const reply = (id: string, ordinal: number, text: string, apiError = false): TranscriptItem => ({ id, kind: "assistant-text", ordinal, text, ...(apiError ? { apiError } : {}) });

describe("reading for the preview", () => {
  beforeEach(() => {
    readMock.mockReset();
  });

  it("searchThreads asks thread.search for three hits per thread, at its default limit", async () => {
    readMock.mockResolvedValue({ threads: { items: [], more: false, total: 0 }, groups: { items: [], more: false, total: 0, hitCount: 0 } });
    await searchThreads("login", {}, conn);
    expect(readMock).toHaveBeenCalledWith("thread.search", { query: "login", perThread: 3 }, { conn, signal: undefined });
  });

  it("readHitItem reads the one item whole, and a gone item is null", async () => {
    readMock.mockResolvedValueOnce(page([reply("i-7", 7, "the answer")]));
    expect(await readHitItem("s-1", "i-7", conn)).toMatchObject({ id: "i-7", kind: "text", text: "the answer", parentToolUseId: "" });
    expect(readMock).toHaveBeenCalledWith("thread.read", { thread: "s-1", item: "i-7" }, { conn });
    readMock.mockRejectedValueOnce(new FailedRead({ code: "not-found", error: "gone" } as never));
    expect(await readHitItem("s-1", "i-7", conn)).toBeNull();
  });

  it("a question hit has its questions and answers", async () => {
    const input = JSON.stringify({ questions: [{ question: "Which?", options: [] }] });
    readMock.mockResolvedValueOnce(
      page([{ id: "q-1", kind: "question", ordinal: 3, request: { requestId: "r", kind: "question", tool: "AskUserQuestion", input, suggestions: [], questions: [], state: "allowed", decision: "allow-session", answers: [{ question: "Which?", answer: "This one" }] } }]),
    );
    const v = await readHitItem("s-1", "q-1", conn);
    expect(v?.kind === "question" && v.request).toMatchObject({ inputJson: input, answers: { "Which?": "This one" }, state: "allowed", decision: "allow_session" });
  });

  it("readPromptBefore reads the user's messages before the hit, whole, and takes the last that no wake sent", async () => {
    readMock.mockResolvedValueOnce(page([user("u-63", 63, "second"), user("w-66", 66, "x", { origin: "wake", wakeTitle: "done" })], "u-63"));
    expect((await readPromptBefore("s-1", "a-68", conn))?.id).toBe("u-63");
    expect(readMock).toHaveBeenCalledTimes(1);
    expect(readMock).toHaveBeenCalledWith("thread.read", { thread: "s-1", before: "a-68", kinds: ["user-message"], limit: PROMPT_PAGE, full: true }, { conn });
  });

  it("readPromptBefore reads further back while a page has only wakes, and is null at the thread's start", async () => {
    readMock.mockResolvedValueOnce(page([user("w-9", 9, "x", { origin: "wake" })], "w-9")).mockResolvedValueOnce(page([user("u-1", 1, "first")]));
    expect((await readPromptBefore("s-1", "a-10", conn))?.id).toBe("u-1");
    expect(readMock.mock.calls[1]?.[1]).toMatchObject({ before: "w-9" });
    readMock.mockResolvedValueOnce(page([]));
    expect(await readPromptBefore("s-1", "a-2", conn)).toBeNull();
    readMock.mockRejectedValueOnce(new FailedRead({ code: "changed", error: "the item is no longer in the conversation" } as never));
    expect(await readPromptBefore("s-1", "a-gone", conn)).toBeNull();
  });

  it("a message the user took back is no prompt", async () => {
    readMock.mockResolvedValueOnce(page([user("u-1", 1, "first"), user("u-2", 2, "taken back", { delivery: "cancelled" })]));
    expect((await readPromptBefore("s-1", "a-3", conn))?.id).toBe("u-1");
  });

  it("readLastReply skips an API error", async () => {
    readMock.mockResolvedValueOnce(page([reply("a-1", 1, "mine"), reply("a-2", 2, "overloaded", true)]));
    expect((await readLastReply("s-1", conn))?.id).toBe("a-1");
    expect(readMock).toHaveBeenCalledWith("thread.read", { thread: "s-1", kinds: ["assistant-text"], limit: 8, full: true }, { conn });
  });
});
