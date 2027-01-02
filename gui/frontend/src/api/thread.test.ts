import { describe, expect, it, vi } from "vitest";
import { create } from "@bufbuild/protobuf";
import { timestampFromMs } from "@bufbuild/protobuf/wkt";
import { MessageOrigin, ThreadEventSchema, ThreadItemDelta_Field, ThreadItemSchema, ThreadRequestState, ToolCallStatus } from "@/gen/codefoundry/v1/thread_pb";
import type { ThreadSearchResult } from "@/pagelib/operations";
import { listPrompts, mergePrompts, toThreadEventView, toThreadItemView, type SentPromptView } from "./thread";

// thread.search's answers, by the reads' arguments.
const searched = vi.hoisted(() => ({ calls: [] as unknown[], answer: (): unknown => ({}) }));
vi.mock("./reads", async (orig) => ({
  ...(await orig<typeof import("./reads")>()),
  read: (name: string, args: Record<string, unknown>) => {
    searched.calls.push({ name, args });
    return Promise.resolve(searched.answer());
  },
}));
import { themeById } from "@/themes";

describe("toThreadItemView: theme cards", () => {
  const nord = themeById.get("nord");
  if (!nord) throw new Error("no nord");
  const t = nord.base.terminal;
  const file = {
    id: "nord-warmer",
    name: "Nord, warmer",
    scheme: "dark",
    from: "nord",
    createdBy: "s-1",
    base: { ...nord.base, link: "", terminal: { foreground: t.foreground, cursor: "", cursorText: "", selection: "", ansi: [...t.ansi] } },
    overrides: { "--cf-sidebar-row-selected": "#3b4252" },
  };
  const v = (theme: object | undefined, applied: boolean, previous: string, undo = {}) =>
    toThreadItemView(create(ThreadItemSchema, { id: "c", ordinal: 3n, payload: { case: "theme", value: { theme, applied, previous, ...undo } } } as never));

  it("maps the file as saved, applied, what it replaced and its undo", () => {
    const got = v(file, true, "github-dark", { undoId: "u-1", undone: true });
    expect(got).toMatchObject({ kind: "theme", applied: true, previous: "github-dark", undoId: "u-1", undone: true });
    expect(v(file, true, "github-dark")).toMatchObject({ undoId: "", undone: false });
    if (got?.kind !== "theme") throw new Error("not a theme item");
    expect(got.theme).toMatchObject({ id: "nord-warmer", name: "Nord, warmer", scheme: "dark", from: "nord", createdBy: "s-1", overrides: { "--cf-sidebar-row-selected": "#3b4252" } });
    expect(got.theme?.base.canvas).toBe(nord.base.canvas);
  });

  it("a file the GUI's rules refuse is null (the card is not drawn)", () => {
    expect(v({ ...file, overrides: { "--cf-icon": "#ffffff" } }, false, "")).toMatchObject({ kind: "theme", theme: null, applied: false, previous: "" });
    expect(v(undefined, false, "")).toMatchObject({ kind: "theme", theme: null });
  });
});

describe("toThreadItemView", () => {
  it("maps every payload kind", () => {
    const base = { id: "i", ordinal: 7n, parentToolUseId: "p", createdAt: timestampFromMs(1000), updatedAt: timestampFromMs(2000), streaming: true };
    const v = (payload: object) => toThreadItemView(create(ThreadItemSchema, { ...base, payload } as never));
    expect(v({ case: "userMessage", value: { text: "hi", attachments: ["/a.png"], composerText: "![a.png](cf-attachment://0) hi" } })).toEqual({
      id: "i",
      ordinal: 7,
      parentToolUseId: "p",
      createdAtMs: 1000,
      updatedAtMs: 2000,
      streaming: true,
      kind: "user",
      text: "hi",
      attachments: ["/a.png"],
      composerText: "![a.png](cf-attachment://0) hi",
    });
    expect(v({ case: "userMessage", value: { text: "hi", origin: MessageOrigin.USER } })).not.toHaveProperty("wake");
    expect(v({ case: "userMessage", value: { text: "[code-foundry wake] T", origin: MessageOrigin.WAKE, wakeTitle: "T", wakeJson: "{}" } })).toMatchObject({
      kind: "user",
      text: "[code-foundry wake] T",
      wake: { title: "T", json: "{}" },
    });
    expect(v({ case: "toolCall", value: { toolUseId: "t", name: "Bash", inputJson: "{}", status: ToolCallStatus.ERROR, output: "x", isError: true, resultJson: "" } })).toMatchObject({
      kind: "tool",
      status: "error",
      isError: true,
    });
    expect(v({ case: "question", value: { requestId: "r", state: ThreadRequestState.PENDING, answers: { Q: "A" } } })).toMatchObject({ kind: "question", request: { requestId: "r", state: "pending", answers: { Q: "A" } } });
    expect(v({ case: "question", value: { requestId: "r", state: ThreadRequestState.PENDING } })).not.toHaveProperty("request.passedUp");
    expect(v({ case: "question", value: { requestId: "pu-1", state: ThreadRequestState.PENDING, passedUp: { fromThreadId: "s-w", fromName: "Resize", threadAsk: true, assuming: "only the gutters" } } })).toMatchObject({
      request: { requestId: "pu-1", passedUp: { threadId: "s-w", name: "Resize", threadAsk: true, assuming: "only the gutters", byApp: false } },
    });
    expect(v({ case: "permission", value: { requestId: "pu-2", toolName: "Write", state: ThreadRequestState.PENDING, passedUp: { fromThreadId: "s-w", fromName: "Docs", byApp: true } } })).toMatchObject({
      kind: "permission",
      request: { requestId: "pu-2", toolName: "Write", passedUp: { threadId: "s-w", name: "Docs", threadAsk: false, assuming: "", byApp: true } },
    });
    expect(v({ case: "permission", value: { requestId: "rq-1", toolName: "code-foundry", state: ThreadRequestState.PENDING, app: { action: "terminal.new", summary: "Run jq", note: "Runs in ~.", allowLabel: "Run once", denyLabel: "Deny", inThread: true } } })).toMatchObject({
      request: { requestId: "rq-1", app: { action: "terminal.new", summary: "Run jq", note: "Runs in ~.", allowLabel: "Run once", denyLabel: "Deny", danger: false, inThread: true } },
    });
    expect(v({ case: "permission", value: { requestId: "rq-2", state: ThreadRequestState.PENDING, app: { action: "terminal.text", terminal: { name: "zsh", folder: "~/src", command: "make release", tail: ["release: tag exists"] } } } })).toMatchObject({
      request: { app: { action: "terminal.text", terminal: { name: "zsh", folder: "~/src", command: "make release", tail: ["release: tag exists"] } } },
    });
    expect(v({ case: "permission", value: { requestId: "rq-1", state: ThreadRequestState.PENDING, app: { action: "terminal.new" } } })).not.toHaveProperty("request.app.terminal");
    expect(v({ case: "permission", value: { requestId: "r", state: ThreadRequestState.PENDING } })).not.toHaveProperty("request.app");
    expect(v({ case: "turnEnd", value: { subtype: "success", durationMs: 1234n, costUsd: 0.5, inputTokens: 3n, errors: ["e"] } })).toMatchObject({ kind: "turnEnd", durationMs: 1234, costUsd: 0.5, inputTokens: 3, errors: ["e"] });
    expect(v({ case: "compaction", value: { trigger: "manual", preTokens: 10n, postTokens: 2n } })).toMatchObject({ kind: "compaction", preTokens: 10, postTokens: 2 });
    expect(v({ case: "note", value: { text: "Forked from base" } })).toMatchObject({ kind: "note", text: "Forked from base", createdBy: "" });
    expect(v({ case: "note", value: { text: "Created by P", createdBy: "s-p" } })).toMatchObject({ kind: "note", text: "Created by P", createdBy: "s-p" });
    expect(v({ case: undefined })).toBeNull();
  });

  it("marks Claude Code's API-error text, and only it", () => {
    const v = (payload: object) => toThreadItemView(create(ThreadItemSchema, { id: "i", payload } as never));
    expect(v({ case: "assistantText", value: { text: "Invalid API key", apiError: true } })).toMatchObject({ kind: "text", text: "Invalid API key", apiError: true });
    expect(v({ case: "assistantText", value: { text: "hi" } })).not.toHaveProperty("apiError");
  });
});

describe("toThreadEventView", () => {
  it("maps snapshots, deltas and the pending snapshot; drops unknown fields", () => {
    const snap = toThreadEventView(create(ThreadEventSchema, { event: { case: "snapshot", value: { threadId: "s", seq: 9n, items: [{ id: "a", payload: { case: "assistantText", value: { text: "x" } } }], pending: [{ requestId: "r", itemId: "perm-r", toolName: "Bash", summary: "Bash ls" }] } } }));
    expect(snap).toMatchObject({ kind: "snapshot", seq: 9, items: [{ id: "a", kind: "text", text: "x" }], pending: [{ requestId: "r" }] });
    expect(snap?.kind === "snapshot" && snap.pending[0]).not.toHaveProperty("fromThreadId");
    const passed = toThreadEventView(create(ThreadEventSchema, { event: { case: "pending", value: { threadId: "s", seq: 4n, pending: [{ requestId: "pu-1", itemId: "q", question: true, summary: "From W: ?", fromThreadId: "s-w" }] } } }));
    expect(passed).toMatchObject({ kind: "pending", pending: [{ requestId: "pu-1", fromThreadId: "s-w" }] });
    const delta = (field: ThreadItemDelta_Field) => toThreadEventView(create(ThreadEventSchema, { event: { case: "delta", value: { threadId: "s", seq: 10n, itemId: "a", field, text: "y" } } }));
    expect(delta(ThreadItemDelta_Field.TEXT)).toMatchObject({ kind: "delta", field: "text", seq: 10 });
    expect(delta(ThreadItemDelta_Field.INPUT)).toMatchObject({ field: "input" });
    expect(delta(ThreadItemDelta_Field.UNSPECIFIED)).toBeNull();
    expect(toThreadEventView(create(ThreadEventSchema, { event: { case: "pendingSnapshot", value: { threads: [{ threadId: "s", seq: 3n, pending: [] }] } } }))).toEqual({
      kind: "pendingSnapshot",
      threads: [{ threadId: "s", seq: 3, pending: [] }],
    });
  });
});

describe("listPrompts", () => {
  it("reads thread.search --role user whole and maps the prompts to view models", async () => {
    searched.calls = [];
    searched.answer = (): ThreadSearchResult => ({
      threads: { items: [], more: false, total: 0 },
      groups: { items: [], more: false, total: 0, hitCount: 0 },
      prompts: {
        items: [
          { threadId: "s-3", threadName: "Fix resize race", itemId: "u1", text: "see src/a.ts", composerText: "see [a.ts](cf-file://r/src/a.ts)", createdAt: new Date(1_800_000_000_000).toISOString() },
          { threadId: "s-4", itemId: "u2", text: "retry" },
        ],
        more: true,
      },
    });
    const got = await listPrompts({ of: [{ projects: ["repo-cf"] }], query: "a", limit: 50 });
    expect(searched.calls).toEqual([{ name: "thread.search", args: { role: "user", projects: ["repo-cf"], full: true, limit: 50, query: "a" } }]);
    expect(got).toEqual({
      prompts: [
        { threadId: "s-3", threadName: "Fix resize race", itemId: "u1", text: "see src/a.ts", composerText: "see [a.ts](cf-file://r/src/a.ts)", sentAt: new Date(1_800_000_000_000) },
        { threadId: "s-4", threadName: "", itemId: "u2", text: "retry", composerText: "", sentAt: new Date(0) },
      ],
      more: true,
    });
  });

  it("names each read: a thread, no project, every thread", async () => {
    searched.calls = [];
    searched.answer = () => ({ prompts: { items: [], more: false } });
    await listPrompts({ of: [{ thread: "s-1" }, { projects: [] }, "all"], limit: 5 });
    expect(searched.calls).toEqual([
      { name: "thread.search", args: { role: "user", thread: "s-1", full: true, limit: 5 } },
      { name: "thread.search", args: { role: "user", noProject: true, full: true, limit: 5 } },
      { name: "thread.search", args: { role: "user", full: true, limit: 5 } },
    ]);
  });
});

describe("mergePrompts", () => {
  const p = (thread: string, item: string, at: number): SentPromptView => ({ threadId: thread, threadName: "", itemId: item, text: item, composerText: "", sentAt: new Date(at) });
  const ids = (r: { prompts: SentPromptView[] }) => r.prompts.map((x) => x.itemId);

  it("puts the pages together newest first, once each, at most the limit", () => {
    const a = { prompts: [p("s-1", "a3", 30), p("s-1", "a1", 10)], more: false };
    const b = { prompts: [p("s-2", "b4", 40), p("s-1", "a3", 30), p("s-2", "b2", 20)], more: false };
    expect(ids(mergePrompts([a, b], 10))).toEqual(["b4", "a3", "b2", "a1"]);
    expect(mergePrompts([a, b], 10).more).toBe(false);
    expect(ids(mergePrompts([a, b], 3))).toEqual(["b4", "a3", "b2"]);
    expect(mergePrompts([a, b], 3).more).toBe(true);
  });

  it("stops at the oldest prompt of a page that has more, which may lack newer ones", () => {
    const cut = { prompts: [p("s-1", "a5", 50), p("s-1", "a3", 30)], more: true };
    const whole = { prompts: [p("s-2", "b4", 40), p("s-2", "b2", 20), p("s-2", "b1", 10)], more: false };
    const got = mergePrompts([cut, whole], 10);
    expect(ids(got)).toEqual(["a5", "b4", "a3"]);
    expect(got.more).toBe(true);
  });
});
