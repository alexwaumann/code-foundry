import { ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { citeLink, citeToken, type Citation } from "@/lib/citation";
import { chipToken } from "@/lib/prompt";
import { emberFocusDraftKey } from "@/lib/threadDraft";

const commands = vi.hoisted(() => ({ invokeConfirmed: vi.fn(), refreshCommands: vi.fn() }));
const stageAttachment = vi.hoisted(() => vi.fn());
vi.mock("@/api/threads", async (orig) => ({ ...(await orig<typeof import("@/api/threads")>()), stageAttachment }));
vi.mock("./commands", async (importOriginal) => ({ ...(await importOriginal<typeof import("./commands")>()), ...commands }));
vi.mock("./context", () => ({ getUiContext: (target: { id: string }) => ({ activeThreadId: target.id }) }));

const { sendThreadDraft, threadDraftKey } = await import("./threadActions");
const { addAttachments, getDraft, putCitation, stageCitation, updateDraft, useComposeStore } = await import("./compose");
const { getCommentText, getEditing, getOpenComment, openComment, useCiteStore } = await import("./cite");
const { useEmberStore } = await import("@/ember/stores/ember");
const { EmberWorld } = await import("@/ember/test/emberBoard");
const { workQuote, messageQuote } = await import("@/ember/lib/emberReply");

const key = threadDraftKey("s-2");

beforeEach(() => {
  vi.clearAllMocks();
  useComposeStore.setState({ drafts: {} });
  updateDraft(key, { text: "hello while down", error: null, phase: "idle" });
});

describe("sending while a region is being captured", () => {
  const c: Citation = {
    id: "c01", threadId: "s-2", itemId: "i1", text: "Chart", start: 0, end: 0, prefix: "", suffix: "", comment: "",
    region: { path: [1], tag: "svg", label: "Chart", context: "July", box: [0, 0, 1, 1] },
  };
  it("waits for the PNG, keeps an intervening edit, and uses the resulting attachment once", async () => {
    let finish!: (file: File) => void;
    const file = new Promise<File>(resolve => { finish = resolve; });
    putCitation(key, c);
    updateDraft(key, { text: citeToken(c.id) });
    stageAttachment.mockResolvedValueOnce("/stage/crop.png");
    commands.invokeConfirmed.mockResolvedValueOnce({});
    stageCitation(key, c.id, file);
    putCitation(key, { ...c, comment: "Zoom in" });
    const sent = sendThreadDraft("s-2");
    await Promise.resolve();
    expect(commands.invokeConfirmed).not.toHaveBeenCalled();
    finish(new File(["png"], "citation.png", {type: "image/png"}));
    expect(await sent).toBe(true);
    expect(commands.invokeConfirmed).toHaveBeenCalledOnce();
    const args = (commands.invokeConfirmed.mock.calls[0] as [string, Record<string, string>])[1];
    expect(args.attachments).toBe("/stage/crop.png");
    expect(args.text).toContain("Zoom in");
  });

  it("preserves a draft if its crop could not be restored", async () => {
    putCitation(key, c);
    updateDraft(key, { text: citeToken(c.id) });
    expect(await sendThreadDraft("s-2")).toBe(false);
    expect(commands.invokeConfirmed).not.toHaveBeenCalled();
    expect(getDraft(key)).toMatchObject({ text: citeToken(c.id), phase: "idle" });
    expect(getDraft(key).error).toContain("cited image");
  });
});

describe("Ember Focus sends", () => {
  const focus = { threadId: "s-2", id: "user-1", title: "Release notes" };
  const focused = emberFocusDraftKey("s-2", focus.id);
  const other = emberFocusDraftKey("s-2", "user-2");
  const staged = "/att/one.png";

  beforeEach(() => {
    URL.createObjectURL = () => "blob:one";
    URL.revokeObjectURL = vi.fn();
    stageAttachment.mockResolvedValue(staged);
  });

  it("keeps a refused draft, reuses its staged file and sends its chips and quote only to the originating thread", async () => {
    updateDraft(other, { text: "another request" });
    const [image] = addAttachments(focused, [new File(["one"], "one.png", { type: "image/png" })]);
    const quote = { id: "c1", threadId: "s-2", itemId: "i1", text: "hello", start: 0, end: 5, prefix: "", suffix: "", comment: "why?" };
    putCitation(focused, quote);
    const text = `Compare ${chipToken(image?.id ?? "", "one.png")} with ${citeToken(quote.id)}`;
    updateDraft(focused, { text });
    commands.invokeConfirmed.mockResolvedValueOnce(null).mockResolvedValueOnce({ message: "", resultJson: "" });
    expect(await sendThreadDraft("s-2", focus)).toBe(false);
    expect(getDraft(focused)).toMatchObject({ text, phase: "idle", attachments: [{ stagedPath: staged }], citations: { c1: quote } });
    expect(await sendThreadDraft("s-2", focus)).toBe(true);
    expect(stageAttachment).toHaveBeenCalledOnce();
    expect(commands.invokeConfirmed).toHaveBeenLastCalledWith("thread.send", {
      thread: "s-2", text: `Continue request [user-1]\n[Focus]\nCompare [Image: one.png; ref=${staged}] with ${citeLink(quote)}`,
      "composer-text": `Compare ${chipToken("0", "one.png")} with ${citeLink(quote)}`, attachments: staged,
    }, { activeThreadId: "s-2" });
    expect(useComposeStore.getState().drafts[focused]).toBeUndefined();
    expect(getDraft(key)).toMatchObject({ text: "hello while down" });
    expect(getDraft(other).text).toBe("another request");
  });

  it("uses a readable fallback for attachment tiles alone and keeps the header out of later plain prompts", async () => {
    addAttachments(focused, [new File(["one"], "one.png", { type: "image/png" })]);
    commands.invokeConfirmed.mockResolvedValueOnce({}).mockResolvedValueOnce({});
    expect(await sendThreadDraft("s-2", focus)).toBe(true);
    expect(commands.invokeConfirmed).toHaveBeenLastCalledWith("thread.send", {
      thread: "s-2", text: "Continue request [user-1]\n[Focus]\n", "composer-text": "Re · Release notes", attachments: staged,
    }, { activeThreadId: "s-2" });
    updateDraft(focused, { text: "Try again" });
    expect(await sendThreadDraft("s-2", focus)).toBe(true);
    expect(commands.invokeConfirmed).toHaveBeenLastCalledWith("thread.send", {
      thread: "s-2", text: "Continue request [user-1]\n[Focus]\nTry again", "composer-text": "Try again",
    }, { activeThreadId: "s-2" });
  });

  it("never falls through to a populated main draft when the target is stale or the focused draft empty", async () => {
    expect(await sendThreadDraft("s-2", { ...focus, threadId: "s-1" })).toBe(false);
    expect(await sendThreadDraft("s-2", focus)).toBe(false);
    expect(commands.invokeConfirmed).not.toHaveBeenCalled();
    expect(getDraft(key).text).toBe("hello while down");
  });
});

describe("a Reply to a task or request", () => {
  const quote = (body: Omit<Citation, "id">, id = "c1") => {
    putCitation(key, { ...body, id });
    updateDraft(key, { text: `${citeToken(id)} Which one first?` });
  };
  const board = () => {
    const b = new EmberWorld().board();
    useEmberStore.setState({ board: { ...b, status: { ...b.status, threadId: "s-2" }, requests: [{ id: "r-1", itemId: "u1", title: "Release notes", taskIds: ["t-1a2b3c4d"], followupIds: [], decisionIds: [], createdAtMs: 1, updatedAtMs: 1 }] } });
  };

  it.each<[string, () => Omit<Citation, "id">, string]>([
    ["a quoted task joins its request", () => workQuote("s-2", "a-1", { kind: "task", id: "t-1a2b3c4d", title: "Add release notes for 0.20" }), "Continue request [r-1]\n"],
    ["a quoted request joins it", () => workQuote("s-2", "u1", { kind: "request", id: "r-1", title: "Release notes" }), "Continue request [r-1]\n"],
    ["a quoted message is only a quote", () => messageQuote("s-2", "a-1", "The notes are up.") ?? workQuote("s-2", "", { kind: "task", id: "x", title: "x" }), ""],
  ])("%s; the bubble shows only the composer", async (_, body, marker) => {
    board();
    const c = body();
    quote(c);
    commands.invokeConfirmed.mockResolvedValueOnce({});
    expect(await sendThreadDraft("s-2")).toBe(true);
    const args = (commands.invokeConfirmed.mock.calls[0] as [string, Record<string, string>])[1];
    expect(args.text).toBe(`${marker}${citeLink(c)} Which one first?`);
    if (marker) expect(args["composer-text"]).toBe(`${citeLink(c)} Which one first?`);
    useEmberStore.setState({ board: null });
  });
});

// What the composer shows for each failure is api/stream.test.ts's (sendErrorMessage).
describe("sendThreadDraft", () => {
  it("a send that never reached the daemon (WebKit's failed fetch) keeps the message and says why", async () => {
    commands.invokeConfirmed.mockRejectedValueOnce(ConnectError.from(new TypeError("Load failed")));
    expect(await sendThreadDraft("s-2")).toBe(false);
    expect(getDraft(key)).toMatchObject({
      text: "hello while down",
      phase: "idle",
      error: "Code Foundry's daemon is not reachable; your message is kept. Retry when it is back.",
    });
  });

  it("a send that went clears the draft", async () => {
    commands.invokeConfirmed.mockResolvedValueOnce({ message: "", resultJson: "" });
    expect(await sendThreadDraft("s-2")).toBe(true);
    expect(getDraft(key).text).toBe("");
  });
});

describe("sendThreadDraft with a chip's comment open for editing", () => {
  const quote = { threadId: "s-2", itemId: "i1", text: "the branch is pushed", start: 0, end: 20, prefix: "", suffix: "" };
  beforeEach(() => {
    useCiteStore.setState({ editing: {}, comments: {}, texts: {}, flash: null });
    putCitation(key, { ...quote, id: "c1", comment: "old" });
    updateDraft(key, { text: "See [Assistant quote](cf-cite://c1)" });
    useCiteStore.setState({ editing: { [key]: "c1" } });
    openComment(key, { anchor: { itemId: "i1", start: 0, end: 20, x: "end" }, body: { ...quote, comment: "old" }, editId: "c1", tint: "cf-cite-mark" }, "new, typed");
  });

  it("a send that went carries the saved comment (sending does not save) and keeps the popover as a new quote's", async () => {
    commands.invokeConfirmed.mockResolvedValueOnce({ message: "", resultJson: "" });
    expect(await sendThreadDraft("s-2")).toBe(true);
    const sent = (commands.invokeConfirmed.mock.calls[0] as [string, Record<string, string>])[1].text;
    expect(sent).toContain("comment=old");
    expect(sent).not.toContain("typed");
    expect(getOpenComment(key)).toMatchObject({ editId: null, tint: "cf-cite-held" });
    expect(getCommentText(key)).toBe("new, typed");
    expect(getEditing(key)).toBeUndefined();
  });

  it("a send that failed leaves the edit as it was", async () => {
    commands.invokeConfirmed.mockResolvedValueOnce(null);
    expect(await sendThreadDraft("s-2")).toBe(false);
    expect(getOpenComment(key)?.editId).toBe("c1");
    expect(getCommentText(key)).toBe("new, typed");
    expect(getEditing(key)).toBe("c1");
  });
});
