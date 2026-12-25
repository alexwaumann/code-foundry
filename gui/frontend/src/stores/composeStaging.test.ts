import { Code, ConnectError } from "@connectrpc/connect";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chipToken } from "@/lib/prompt";
import { daemon, invocationsOf, lastInvocation, refuse, resetDaemon } from "@/test/daemonFakes";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
// Each stage and each read waits for the test (its resolve or reject).
type Pending<T> = { name: string; pages: number | null; resolve: (v: T) => void; reject: (e: unknown) => void };
const net = vi.hoisted(() => ({
  stages: [] as Pending<string>[],
  reads: [] as (Pending<{ data: Uint8Array; mimeType: string } | null> & { path: string })[],
}));
vi.mock("@/api/threads", async (orig) => ({
  ...(await orig<typeof import("@/api/threads")>()),
  stageAttachment: (file: { name: string }, pages: number | null = null) => new Promise<string>((resolve, reject) => net.stages.push({ name: file.name, pages, resolve, reject })),
  readAttachment: (path: string) => new Promise((resolve, reject) => net.reads.push({ name: path, path, pages: null, resolve, reject })),
}));
// pdf.js does not run in jsdom: each test says what a PDF turns out to be.
const pdfSummary = vi.hoisted(() => vi.fn());
vi.mock("@/lib/pdf", () => ({ pdfSummary, loadPdf: () => new Promise(() => undefined) }));

const { addAttachments, getDraft, loadDraftAttachments, restoreAttachments, sendDraft, settleStaging, updateDraft, useComposeStore } = await import("./compose");
const { useHealthStore } = await import("./health");

/**
 * An attachment is saved on the daemon as it is attached, so a draft can keep it across a
 * restart: the background stage, a send that comes while it runs, and a draft put back from its
 * records, its bytes read back later or found gone.
 */

const HOME = "home:";
const DEFAULTS = { model: "m", effort: "e" };
const png = (name: string) => new File([new Uint8Array(68)], name, { type: "image/png" });
const pdf = (name: string) => new File([new Uint8Array(900)], name, { type: "application/pdf" });
const unavailable = () => new ConnectError("connection refused", Code.Unavailable);
const flush = () => new Promise((r) => setTimeout(r, 0));
const record = (id: string, path: string, name = `${id}.png`) => ({ id, path, name, type: "image/png", size: 68, kind: "image" as const, pages: null });

beforeEach(() => {
  resetDaemon();
  net.stages.length = 0;
  net.reads.length = 0;
  pdfSummary.mockReset();
  pdfSummary.mockImplementation(() => new Promise(() => undefined));
  useComposeStore.setState({ drafts: {} });
  useHealthStore.setState({ status: "ok" });
  daemon.handlers.set("thread.new", () => ({ message: "", resultJson: JSON.stringify({ thread: { id: "s-new" }, reused: false }) }));
});

afterEach(async () => {
  vi.useRealTimers();
  // Nothing left under way for the next test (settleStaging waits for what is).
  for (const st of net.stages) st.resolve("/att/done.png");
  for (const r of net.reads) r.resolve(null);
  await flush();
});

describe("staging as attached", () => {
  it("stages each pasted file at once, in order, and the path lands on it", async () => {
    const [a, b] = addAttachments(HOME, [png("one.png"), png("two.png")]);
    expect(net.stages.map((s) => s.name)).toEqual(["one.png", "two.png"]);
    expect(getDraft(HOME).attachments.map((x) => x.stagedPath)).toEqual([null, null]);
    net.stages[1]?.resolve("/att/2.png");
    net.stages[0]?.resolve("/att/1.png");
    await flush();
    expect(getDraft(HOME).attachments.map((x) => [x.id, x.stagedPath])).toEqual([
      [a?.id, "/att/1.png"],
      [b?.id, "/att/2.png"],
    ]);
  });

  it("finds the attachment where its draft moved meanwhile (a compose tab's text becoming a draft)", async () => {
    addAttachments("web", [png("one.png")]);
    useComposeStore.setState((s) => {
      const { web, ...rest } = s.drafts;
      return { drafts: web ? { ...rest, "draft:d-1": web } : rest };
    });
    net.stages[0]?.resolve("/att/1.png");
    await flush();
    expect(getDraft("draft:d-1").attachments[0]?.stagedPath).toBe("/att/1.png");
    expect(useComposeStore.getState().drafts.web).toBeUndefined();
  });

  it("a stage that fails says nothing, and is tried again once the daemon answers again", async () => {
    addAttachments(HOME, [png("one.png")]);
    net.stages[0]?.reject(unavailable());
    await flush();
    expect(getDraft(HOME)).toMatchObject({ error: null, notice: null });
    expect(getDraft(HOME).attachments[0]?.stagedPath).toBeNull();
    useHealthStore.setState({ status: "error" });
    expect(net.stages).toHaveLength(1);
    useHealthStore.setState({ status: "ok" });
    expect(net.stages).toHaveLength(2);
    net.stages[1]?.resolve("/att/1.png");
    await flush();
    expect(getDraft(HOME).attachments[0]?.stagedPath).toBe("/att/1.png");
  });

  it("a PDF is staged once counted, with its count, while its first page is still drawing", async () => {
    pdfSummary.mockResolvedValue({ pages: 3, thumb: new Promise(() => undefined) });
    addAttachments(HOME, [pdf("spec.pdf")]);
    expect(net.stages).toHaveLength(0);
    await flush();
    expect(net.stages.map((s) => [s.name, s.pages])).toEqual([["spec.pdf", 3]]);
  });

  it("a send while the stage runs waits for it and stages nothing again; one not staged yet is staged by the send", async () => {
    addAttachments(HOME, [png("one.png")]);
    net.stages[0]?.reject(unavailable());
    await flush();
    addAttachments(HOME, [png("two.png")]);
    const [one, two] = getDraft(HOME).attachments;
    updateDraft(HOME, { text: `see ${chipToken(one?.id ?? "", "one.png")} ${chipToken(two?.id ?? "", "two.png")}` });
    const sent = sendDraft({ kind: "home" }, DEFAULTS);
    await flush();
    // two.png's background stage is the one the send waits for; one.png is staged by the send.
    expect(net.stages.map((s) => s.name)).toEqual(["one.png", "two.png", "one.png"]);
    net.stages[2]?.resolve("/att/1.png");
    await flush();
    net.stages[1]?.resolve("/att/2.png");
    await expect(sent).resolves.toBe(true);
    expect(net.stages).toHaveLength(3);
    expect(lastInvocation("thread.new")?.args.attachments).toBe("/att/1.png\n/att/2.png");
  });

  it("a restart waits for the stages under way, at most as long as it is given", async () => {
    vi.useFakeTimers();
    addAttachments(HOME, [png("one.png")]);
    let settled = false;
    void settleStaging(3000).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(1000);
    expect(settled).toBe(false);
    net.stages[0]?.resolve("/att/1.png");
    await vi.advanceTimersByTimeAsync(0);
    expect(settled).toBe(true);

    addAttachments(HOME, [png("two.png")]);
    settled = false;
    void settleStaging(3000).then(() => (settled = true));
    await vi.advanceTimersByTimeAsync(3000);
    expect(settled).toBe(true);
  });
});

describe("put back from records", () => {
  it("keeps the ids, so the chips name them; a new attachment never takes one", () => {
    const text = `see ${chipToken("a7", "a7.png")}`;
    const back = restoreAttachments([record("a7", "/att/7.png"), record("a3", "/att/3.png")], text);
    expect(back.text).toBe(text);
    expect(back.attachments).toMatchObject([
      { id: "a7", name: "a7.png", stagedPath: "/att/7.png", file: null, url: null, size: 68, kind: "image" },
      { id: "a3", stagedPath: "/att/3.png", file: null },
    ]);
    updateDraft(HOME, { text: back.text, attachments: back.attachments });
    const [added] = addAttachments(HOME, [png("new.png")]);
    expect(Number(added?.id.slice(1))).toBeGreaterThan(7);
  });

  it("an id another draft has already gets a new one, and the text's chips follow it", () => {
    const [taken] = addAttachments("web", [png("other.png")]);
    const id = taken?.id ?? "";
    const back = restoreAttachments([record(id, "/att/x.png", "x.png")], `see ${chipToken(id, "x.png")}`);
    const now = back.attachments[0]?.id ?? "";
    expect(now).not.toBe(id);
    expect(back.text).toBe(`see ${chipToken(now, "x.png")}`);
  });

  it("the bytes read back give the tile its image; a file gone leaves the draft with the notice, its chip staying", async () => {
    const text = `${chipToken("a1", "kept.png")} and ${chipToken("a2", "gone.png")}`;
    updateDraft(HOME, restoreAttachments([record("a1", "/att/1.png", "kept.png"), record("a2", "/att/2.png", "gone.png")], text));
    const loading = loadDraftAttachments(HOME);
    expect(net.reads.map((r) => r.path)).toEqual(["/att/1.png", "/att/2.png"]);
    // Asked again while it reads: no second read.
    void loadDraftAttachments(HOME);
    expect(net.reads).toHaveLength(2);
    net.reads[0]?.resolve({ data: new Uint8Array(68), mimeType: "image/png" });
    net.reads[1]?.resolve(null);
    await loading;
    const d = getDraft(HOME);
    expect(d.attachments).toHaveLength(1);
    expect(d.attachments[0]).toMatchObject({ id: "a1", name: "kept.png", stagedPath: "/att/1.png", url: expect.stringMatching(/^blob:/) as string });
    expect(d.attachments[0]?.file?.name).toBe("kept.png");
    expect(d.text).toBe(text);
    expect(d.notice).toBe("gone.png: no longer staged; attach it again");
  });

  it("the daemon not answering keeps them as they are, for the next try", async () => {
    updateDraft(HOME, restoreAttachments([record("a1", "/att/1.png")], ""));
    const loading = loadDraftAttachments(HOME);
    net.reads[0]?.reject(unavailable());
    await loading;
    expect(getDraft(HOME)).toMatchObject({ notice: null, attachments: [{ id: "a1", file: null, stagedPath: "/att/1.png" }] });
    void loadDraftAttachments(HOME);
    expect(net.reads).toHaveLength(2);
  });

  it("sends at once with the staged paths, the bytes read first: none gone, it goes", async () => {
    const text = `see ${chipToken("a1", "one.png")}`;
    updateDraft(HOME, restoreAttachments([record("a1", "/att/1.png", "one.png")], text));
    const sent = sendDraft({ kind: "home" }, DEFAULTS);
    await flush();
    net.reads[0]?.resolve({ data: new Uint8Array(68), mimeType: "image/png" });
    await expect(sent).resolves.toBe(true);
    expect(net.stages).toHaveLength(0);
    expect(lastInvocation("thread.new")?.args).toMatchObject({ attachments: "/att/1.png", prompt: "see [Image: one.png; ref=/att/1.png]" });
  });

  it("one gone sends nothing: it leaves with the notice and the draft waits for the user", async () => {
    const text = `see ${chipToken("a1", "gone.png")}`;
    updateDraft(HOME, restoreAttachments([record("a1", "/att/1.png", "gone.png")], text));
    const sent = sendDraft({ kind: "home" }, DEFAULTS);
    await flush();
    expect(getDraft(HOME).phase).toBe("attaching");
    net.reads[0]?.resolve(null);
    await expect(sent).resolves.toBe(false);
    expect(invocationsOf("thread.new")).toHaveLength(0);
    expect(getDraft(HOME)).toMatchObject({ phase: "idle", error: null, notice: "gone.png: no longer staged; attach it again", text, attachments: [] });
  });

  it("the daemon unreachable while it checks: the send fails as any send does, nothing removed", async () => {
    updateDraft(HOME, restoreAttachments([record("a1", "/att/1.png")], "go"));
    const sent = sendDraft({ kind: "home" }, DEFAULTS);
    await flush();
    net.reads[0]?.reject(unavailable());
    await expect(sent).resolves.toBe(false);
    expect(getDraft(HOME).attachments).toHaveLength(1);
    expect(getDraft(HOME).error).not.toBeNull();
  });

  it("a staged file gone by the time it is sent: the daemon's refusal says which, and the next send stages it anew", async () => {
    const [a] = addAttachments(HOME, [png("old.png")]);
    net.stages[0]?.resolve("/att/old.png");
    await flush();
    updateDraft(HOME, { text: `see ${chipToken(a?.id ?? "", "old.png")}` });
    daemon.handlers.set("thread.new", () => {
      throw refuse('thread.new: invalid argument: attachment "/att/old.png" is not a staged attachment', Code.InvalidArgument);
    });
    await expect(sendDraft({ kind: "home" }, DEFAULTS)).resolves.toBe(false);
    expect(getDraft(HOME)).toMatchObject({ phase: "idle", error: "old.png: no longer staged; send again to attach it anew", attachments: [{ stagedPath: null }] });
    daemon.handlers.set("thread.new", () => ({ message: "", resultJson: JSON.stringify({ thread: { id: "s-new" }, reused: false }) }));
    const sent = sendDraft({ kind: "home" }, DEFAULTS);
    await flush();
    net.stages[1]?.resolve("/att/new.png");
    await expect(sent).resolves.toBe(true);
    expect(lastInvocation("thread.new")?.args.attachments).toBe("/att/new.png");
  });
});
