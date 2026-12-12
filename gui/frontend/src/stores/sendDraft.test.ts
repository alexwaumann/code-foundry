import { ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const commands = vi.hoisted(() => ({ invokeConfirmed: vi.fn(), refreshCommands: vi.fn() }));
vi.mock("./commands", async (importOriginal) => ({ ...(await importOriginal<typeof import("./commands")>()), ...commands }));
vi.mock("./context", () => ({ getUiContext: (target: { id: string }) => ({ activeThreadId: target.id }) }));

const { sendThreadDraft, threadDraftKey } = await import("./threadActions");
const { getDraft, putCitation, updateDraft } = await import("./compose");
const { getCommentText, getEditing, getOpenComment, openComment, useCiteStore } = await import("./cite");

const key = threadDraftKey("s-2");

beforeEach(() => {
  vi.clearAllMocks();
  updateDraft(key, { text: "hello while down", error: null, phase: "idle" });
});

// What the composer shows for each failure is api/stream.test.ts's (sendErrorMessage).
describe("sendThreadDraft", () => {
  it("keeps a request reference through refusal and uses it once, leaving the text editable", async () => {
    const emberRequest = { threadId: "s-2", id: "r-a", title: "Release notes" };
    updateDraft(key, { emberRequest });
    commands.invokeConfirmed.mockResolvedValueOnce(null).mockResolvedValueOnce({ message: "", resultJson: "" });
    expect(await sendThreadDraft("s-2")).toBe(false);
    expect(getDraft(key)).toMatchObject({ text: "hello while down", emberRequest });
    expect(await sendThreadDraft("s-2")).toBe(true);
    expect(commands.invokeConfirmed).toHaveBeenLastCalledWith("thread.send", {
      id: "s-2", text: "Continue request [r-a]\nhello while down", "composer-text": "Re · Release notes\nhello while down",
    }, { activeThreadId: "s-2" });
    expect(getDraft(key).emberRequest).toBeUndefined();
  });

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
