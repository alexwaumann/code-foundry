import { Code, ConnectError } from "@connectrpc/connect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { citeLink } from "@/lib/citation";
import type { Notice } from "@/lib/notify";

// Cancel and Re-send of a message Claude has not read (docs/notes/cancel-queued-messages.md):
// which command runs with which args, the text back in the composer (the failed-prompt
// notice's Edit path), and the quiet "already read" refusal.

const commands = vi.hoisted(() => ({ runCommand: vi.fn(), runCommandForResult: vi.fn(), invokeConfirmed: vi.fn(), refreshCommands: vi.fn() }));
const stageAttachment = vi.hoisted(() => vi.fn());
const readAttachmentFile = vi.hoisted(() => vi.fn());
vi.mock("@/api/threads", async (orig) => ({ ...(await orig<typeof import("@/api/threads")>()), stageAttachment }));
vi.mock("./attachments", async (orig) => ({ ...(await orig<typeof import("./attachments")>()), readAttachmentFile }));
vi.mock("./commands", async (importOriginal) => ({ ...(await importOriginal<typeof import("./commands")>()), ...commands }));
vi.mock("./context", () => ({ getUiContext: (target: { id: string }) => ({ activeThreadId: target.id }) }));
const notify = vi.hoisted(() => vi.fn<(n: Notice) => void>());
vi.mock("@/lib/notify", () => ({ notify, notifyProgress: vi.fn(), dismissNotice: vi.fn() }));
const focus = vi.hoisted(() => vi.fn());
vi.mock("./cite", async (importOriginal) => ({ ...(await importOriginal<typeof import("./cite")>()), focusCiteTarget: focus }));

const { cancelThreadMessage, goneAttachmentsOf, resendNotSentMessage, sendThreadDraft, THREAD_COMMANDS } = await import("./threadActions");
const { addAttachments, getDraft, updateDraft, clearDraft } = await import("./compose");
const { emberFocusDraftKey, threadDraftKey } = await import("@/lib/threadDraft");
const { tagToken } = await import("@/lib/prompt");

const key = threadDraftKey("s1");
const sent = { text: "Also add a README table", composerText: "", attachments: [] as string[] };

/** runCommandForResult failing with err: calls `expected` like the real one (a toast unless expected), then resolves null. */
function failWith(err: unknown) {
  commands.runCommandForResult.mockImplementationOnce((_name: string, _args: unknown, opts: { expected?: (err: unknown) => boolean }) => {
    if (!opts.expected?.(err)) notify({ level: "error", title: "Cancel Message failed" });
    return Promise.resolve(null);
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  URL.createObjectURL = () => "blob:image";
  URL.revokeObjectURL = vi.fn();
  clearDraft(key);
  vi.stubGlobal("requestAnimationFrame", (fn: () => void) => {
    fn();
    return 0;
  });
});

describe("cancelThreadMessage", () => {
  it("restores a canceled Focus message to its original request even after returning to Main chat", async () => {
    const other = emberFocusDraftKey("s1", "u1");
    updateDraft(key, { text: "Unrelated" });
    commands.runCommandForResult.mockResolvedValueOnce({});
    await cancelThreadMessage("s1", "m1", { text: "Continue request [u1]\n[Focus]\nKeep the links", composerText: "Keep the links", attachments: [] });
    expect(getDraft(other).text).toBe("Keep the links");
    expect(getDraft(key).text).toBe("Unrelated");
    clearDraft(other);
  });

  const fileTag = tagToken({ tagKind: "file", projectId: "p1", path: "src/a.ts" });
  const image = (id: string) => tagToken({ tagKind: "image", id, name: "shot.png" });
  const withFile = { ...sent, composerText: `Check ${fileTag} ${image("0")}`, attachments: ["/stage/shot.png"] };
  const blob = new Blob(["image"], { type: "image/png" });

  it.each([true, false])("waits for a later upload (success: %s) and restores the text, tags and file once", async (success) => {
    let finish = () => {};
    stageAttachment.mockReturnValueOnce(new Promise<string>((resolve, reject) => {
      finish = () => {
        if (success) resolve("/stage/later.png");
        else reject(new Error("upload failed"));
      };
    }));
    commands.invokeConfirmed.mockResolvedValue({ message: "", resultJson: "" });
    updateDraft(key, { text: "later" });
    addAttachments(key, [new File(["later"], "later.png", { type: "image/png" })]);
    const sending = sendThreadDraft("s1");
    expect(getDraft(key).phase).toBe("attaching");
    commands.runCommandForResult.mockResolvedValueOnce({ message: "", resultJson: "" });
    readAttachmentFile.mockResolvedValueOnce(blob);
    const cancelled = cancelThreadMessage("s1", "m1", withFile);
    await vi.waitFor(() => {
      expect(readAttachmentFile).toHaveBeenCalledWith("/stage/shot.png");
    });
    expect(getDraft(key).text).toBe("later");
    expect(focus).not.toHaveBeenCalled();
    expect(await cancelThreadMessage("s1", "m1", withFile)).toBe(false);
    finish();
    expect(await sending).toBe(success);
    expect(await cancelled).toBe(true);
    const d = getDraft(key);
    expect(d.attachments.map((a) => a.name)).toEqual(success ? ["shot.png"] : ["later.png", "shot.png"]);
    expect(d.text).toBe(`${success ? "" : "later\n\n"}Check ${fileTag} ${image(d.attachments.at(-1)?.id ?? "")}`);
    expect(d.error).toBe(success ? null : "upload failed");
    expect(focus).toHaveBeenCalledTimes(1);
    expect(commands.runCommandForResult).toHaveBeenCalledTimes(1);
    expect(readAttachmentFile).toHaveBeenCalledTimes(1);
    if (success) expect(commands.invokeConfirmed).toHaveBeenCalledWith("thread.send", { id: "s1", text: "later", attachments: "/stage/later.png" }, expect.anything());
  });

  it("retries a temporary read failure from the retained payload without cancelling or appending twice", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "", resultJson: "" });
    readAttachmentFile.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(blob);
    expect(await cancelThreadMessage("s1", "m1", withFile)).toBe(false);
    expect(getDraft(key).text).toBe("");
    const n = notify.mock.calls[0]?.[0];
    expect(n).toMatchObject({ level: "error", sticky: true, action: { label: "Retry" } });
    n?.action?.onClick();
    n?.action?.onClick();
    await vi.waitFor(() => {
      expect(focus).toHaveBeenCalledTimes(1);
    });
    expect(getDraft(key).attachments).toHaveLength(1);
    expect(getDraft(key).text).toContain(fileTag);
    expect(commands.runCommandForResult).toHaveBeenCalledTimes(1);
    expect(readAttachmentFile).toHaveBeenCalledTimes(2);
  });

  it("runs thread.message.cancel for the message, quiet, and puts its text in the composer, focused", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "cancelled", resultJson: "{}" });
    expect(await cancelThreadMessage("s1", "m1", sent)).toBe(true);
    expect(THREAD_COMMANDS.cancelMessage).toBe("thread.message.cancel");
    expect(commands.runCommandForResult).toHaveBeenCalledWith("thread.message.cancel", { id: "s1", message: "m1" }, expect.objectContaining({ ctx: { activeThreadId: "s1" }, quiet: true }));
    expect(getDraft(key).text).toBe("Also add a README table");
    expect(focus).toHaveBeenCalledWith(key);
  });

  it("keeps a draft: the cancelled text goes after it, a blank line between (the Edit path's rule)", async () => {
    updateDraft(key, { text: "draft I was typing" });
    commands.runCommandForResult.mockResolvedValueOnce({ message: "cancelled", resultJson: "{}" });
    await cancelThreadMessage("s1", "m1", sent);
    expect(getDraft(key).text).toBe("draft I was typing\n\nAlso add a README table");
  });

  it("restores a crop on its chip, with no extra loose image after removal", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({});
    readAttachmentFile.mockResolvedValueOnce(new Blob(["crop"], { type: "image/png" }));
    const composerText = citeLink({
      threadId: "s1", itemId: "i1", text: "Graph", start: 0, end: 0, prefix: "", suffix: "", comment: "why?",
      region: { tag: "svg", path: [2], box: [0, 0, 1, 1], label: "Graph", context: "Errors", image: 0 },
    });
    await cancelThreadMessage("s1", "m1", { text: "[1]", composerText, attachments: ["/stage/crop.png"] });
    expect(Object.values(getDraft(key).citations)[0]?.region?.stagedPath).toBe("/stage/crop.png");
    expect(getDraft(key).attachments).toEqual([]);
  });

  it("brings the tags back as the composer had them", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "cancelled", resultJson: "{}" });
    const composerText = `Fix ${tagToken({ tagKind: "file", projectId: "p1", path: "src/a.ts" })} please`;
    await cancelThreadMessage("s1", "m1", { text: "Fix src/a.ts please", composerText, attachments: [] });
    expect(getDraft(key).text).toBe(composerText);
  });

  it("Claude read it first: a quiet notice, no error toast, the composer untouched", async () => {
    updateDraft(key, { text: "draft" });
    failWith(new ConnectError("failed precondition: message m1: already read by Claude before it could be cancelled", Code.FailedPrecondition));
    expect(await cancelThreadMessage("s1", "m1", sent)).toBe(false);
    expect(notify.mock.calls.map(([n]) => [n.level, n.title])).toEqual([["info", "Claude already read your message"]]);
    expect(getDraft(key).text).toBe("draft");
    expect(focus).not.toHaveBeenCalled();
  });

  it("another failure toasts as an error and changes nothing", async () => {
    failWith(new ConnectError("thread s1 is archived", Code.FailedPrecondition));
    expect(await cancelThreadMessage("s1", "m1", sent)).toBe(false);
    expect(notify.mock.calls.map(([n]) => n.level)).toEqual(["error"]);
    expect(getDraft(key).text).toBe("");
  });

  it("a second press while the first is on its way sends nothing", async () => {
    let done: (v: unknown) => void = () => {};
    commands.runCommandForResult.mockReturnValueOnce(new Promise((r) => (done = r)));
    const first = cancelThreadMessage("s1", "m1", sent);
    expect(await cancelThreadMessage("s1", "m1", sent)).toBe(false);
    done({ message: "", resultJson: "{}" });
    await first;
    expect(commands.runCommandForResult).toHaveBeenCalledTimes(1);
  });
});

describe("resendNotSentMessage", () => {
  it("runs thread.message.resend for the message, quiet; the draft stays as it is", async () => {
    updateDraft(key, { text: "draft" });
    commands.runCommandForResult.mockResolvedValueOnce({ message: "sent again", resultJson: "{}" });
    expect(await resendNotSentMessage("s1", "m2")).toBe(true);
    expect(commands.runCommandForResult).toHaveBeenCalledWith("thread.message.resend", { id: "s1", message: "m2" }, expect.objectContaining({ quiet: true }));
    expect(getDraft(key).text).toBe("draft");
    expect(notify).not.toHaveBeenCalled();
  });

  it("says which attachments were no longer staged", async () => {
    commands.runCommandForResult.mockResolvedValueOnce({ message: "sent again", resultJson: JSON.stringify({ item: {}, goneAttachments: ["shot.png"] }) });
    await resendNotSentMessage("s1", "m2");
    expect(notify.mock.calls.map(([n]) => [n.level, n.title])).toEqual([["info", "Sent without shot.png"]]);
  });

  it("reads gone attachments defensively", () => {
    expect(goneAttachmentsOf("")).toEqual([]);
    expect(goneAttachmentsOf("not json")).toEqual([]);
    expect(goneAttachmentsOf('{"goneAttachments":["a.png",3]}')).toEqual(["a.png"]);
  });
});
