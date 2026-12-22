import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ThreadView } from "@/api/threads";

vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
// A PDF's pages (pdf.js does not run in jsdom) and the daemon's staging, which names the file with them.
vi.mock("@/lib/pdf", () => ({ pdfSummary: () => Promise.resolve({ pages: 3, thumb: "data:image/png;base64,AA==" }), loadPdf: () => Promise.reject(new Error("no pdf.js")) }));
vi.mock("@/api/threads", async (orig) => ({ ...(await orig<typeof import("@/api/threads")>()), stageAttachment: (_f: unknown, pages: number | null) => Promise.resolve(`/att/0123-${String(pages)}p.pdf`) }));

const { daemon, invocationsOf, refuse, resetDaemon } = await import("@/test/daemonFakes");
const { thread } = await import("@/test/projectsWorld");
const { updateDraft, useComposeStore } = await import("@/stores/compose");
const { useThreadsStore } = await import("@/stores/threads");
const { threadDraftKey } = await import("@/stores/threadActions");
const { useThreadStore } = await import("@/stores/thread");
const { ThreadContext } = await import("./context");
const { ThreadComposer } = await import("./ThreadComposer");
const { useUiStore } = await import("@/stores/ui");
const { useSettingsStore } = await import("@/stores/settings");
const { choiceLabel, EFFORT_CHOICES, PERMISSION_CHOICES } = await import("@/lib/compose");

/**
 * The thread's follow-up composer (ThreadComposer) over the mock's s-r1: its placeholder and
 * Interrupt by whether Claude works, an effort change, the API-retry line on its own clock and
 * a message the daemon refuses. The daemon's thread changes (effort, retry) are store updates
 * here, as its thread events would be.
 */

function put(o: Partial<ThreadView> = {}): void {
  useThreadsStore.setState((s) => ({ byId: { ...s.byId, "s-r1": { ...(s.byId["s-r1"] ?? thread("s-r1", { state: "connected" })), ...o } }, order: ["s-r1"] }));
}

const KEY = threadDraftKey("s-r1");
const editor = () => screen.getByTestId("composer-input");
const draftText = () => useComposeStore.getState().drafts[KEY]?.text ?? "";

beforeEach(() => {
  resetDaemon();
  put();
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useComposeStore.setState({ drafts: {} });
  useThreadsStore.setState({ byId: {}, order: [] });
  useThreadStore.setState({ logs: {}, synced: {}, answering: {} });
});

describe("the follow-up prompt", () => {
  it("says a message while Claude works steers the turn, with the one Interrupt; once idle it asks for a reply, no Interrupt", () => {
    const { rerender } = render(<ThreadComposer threadId="s-r1" pending={[]} busy />);
    expect(editor().getAttribute("aria-placeholder")).toBe("Steer the agent mid-turn. @ files and threads, / skills and commands");
    expect(screen.getAllByRole("button", { name: /Interrupt/ })).toHaveLength(1);
    fireEvent.click(screen.getByTestId("thread-interrupt"));
    expect(invocationsOf("thread.interrupt").map((i) => i.args)).toEqual([{ id: "s-r1" }]);
    rerender(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(editor().getAttribute("aria-placeholder")).toBe("Reply or ask anything. @ files and threads, / skills and commands");
    expect(screen.queryAllByRole("button", { name: /Interrupt/ })).toHaveLength(0);
  });
});

describe("the Compact chip", () => {
  const chip = () => screen.queryByTestId("thread-compact");
  const atPrompt = { state: "connected", status: "idle", statusReason: "at prompt", contextTokens: 412_000 } as const;

  it("comes after attach and the area picker in the left row, past the threshold, with no chevron", () => {
    put({ ...atPrompt, contextTokens: 400_000 });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(chip()).toBeNull();
    act(() => {
      put(atPrompt);
    });
    expect(chip()?.textContent).toBe("Compact · 412K");
    const area = screen.getByTestId("cite-area");
    expect(chip()?.previousElementSibling).toBe(area);
    expect(area.previousElementSibling?.querySelector('[data-testid="thread-attach"]')).toBe(screen.getByTestId("thread-attach"));
    expect(chip()?.querySelectorAll("svg")).toHaveLength(1);
  });

  it("a double click compacts once; it goes while Claude compacts and stays gone once the context came down", async () => {
    put(atPrompt);
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    const c = chip() as HTMLElement;
    fireEvent.click(c, { detail: 1 });
    fireEvent.click(c, { detail: 2 });
    await waitFor(() => {
      expect(invocationsOf("thread.compact").map((i) => i.args)).toEqual([{ id: "s-r1" }]);
    });
    expect(invocationsOf("thread.send")).toEqual([]);
    act(() => {
      put({ status: "busy", statusReason: "compacting" });
    });
    expect(chip()).toBeNull();
    act(() => {
      put({ ...atPrompt, contextTokens: 34_000 });
    });
    expect(chip()).toBeNull();
  });

  it("a second press while the first is on its way sends nothing; once it came back it can be pressed again", async () => {
    let answer: (v: { message: string; resultJson: string }) => void = () => undefined;
    daemon.handlers.set("thread.compact", () => new Promise((resolve) => (answer = resolve)));
    put(atPrompt);
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    fireEvent.click(chip() as HTMLElement, { detail: 1 });
    fireEvent.click(chip() as HTMLElement, { detail: 1 });
    await waitFor(() => {
      expect(invocationsOf("thread.compact")).toHaveLength(1);
    });
    await act(async () => {
      answer({ message: "", resultJson: "" });
      await Promise.resolve();
    });
    fireEvent.click(chip() as HTMLElement, { detail: 1 });
    await waitFor(() => {
      expect(invocationsOf("thread.compact")).toHaveLength(2);
    });
    answer({ message: "", resultJson: "" });
  });

  it("not while a message is on its way, and not in a composer of Ember's thread", () => {
    put(atPrompt);
    updateDraft(KEY, { phase: "starting" });
    const { rerender } = render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(chip()).toBeNull();
    act(() => {
      updateDraft(KEY, { phase: "idle" });
    });
    expect(chip()).not.toBeNull();
    act(() => {
      put({ resident: "ember" });
    });
    rerender(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(chip()).toBeNull();
  });
});

describe("the model pill", () => {
  beforeEach(() => {
    useSettingsStore.setState({
      modelChoices: [
        { value: "claude-opus-5-5[1m]", label: "Opus 5.5" },
        { value: "claude-sonnet-5-5[1m]", label: "Sonnet 5.5" },
      ],
    });
  });
  afterEach(() => {
    useSettingsStore.setState({ modelChoices: null });
  });
  const face = (slot: string) => screen.getByTestId("thread-controls").querySelector(`[data-slot="face-${slot}"]`)?.textContent;

  it("a thread with nothing set says Default; one with its values names them", () => {
    const { rerender } = render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect([face("model"), face("effort"), face("permission")]).toEqual(["Default", undefined, "Default"]);
    act(() => {
      put({ model: "claude-opus-5-5[1m]", effort: "high", permissionMode: "accept-edits" });
    });
    rerender(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect([face("model"), face("effort"), face("permission")]).toEqual(["Opus 5.5", choiceLabel(EFFORT_CHOICES, "high"), choiceLabel(PERMISSION_CHOICES, "accept-edits")]);
  });

  it("a pick sends thread.set-model / thread.set-mode; the value it has already sends nothing; it stays open and Escape hands the prompt the keyboard", async () => {
    put({ model: "claude-opus-5-5[1m]", effort: "high", permissionMode: "accept-edits" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    fireEvent.click(screen.getByTestId("thread-controls"));
    const popover = await screen.findByTestId("thread-controls-popover");
    const stop = (track: string, value: string) => popover.querySelector<HTMLElement>(`[data-testid="thread-controls-${track}"] [data-value="${value}"]`) as HTMLElement;
    fireEvent.click(stop("model", "claude-opus-5-5[1m]"));
    fireEvent.click(stop("model", "claude-sonnet-5-5[1m]"));
    fireEvent.click(stop("permission", "accept-edits"));
    fireEvent.click(stop("permission", "supervised"));
    await waitFor(() => {
      expect(invocationsOf("thread.set-model").map((i) => i.args)).toEqual([{ id: "s-r1", model: "claude-sonnet-5-5[1m]" }]);
    });
    expect(invocationsOf("thread.set-mode").map((i) => i.args)).toEqual([{ id: "s-r1", permission: "supervised" }]);
    expect(screen.queryByTestId("thread-controls-popover")).not.toBeNull();
    fireEvent.keyDown(stop("permission", "supervised"), { key: "Escape" });
    await waitFor(() => {
      expect(screen.queryByTestId("thread-controls-popover")).toBeNull();
    });
    expect(document.activeElement).toBe(editor());
  });
});

describe("the reasoning track", () => {
  async function pick(value: string): Promise<void> {
    fireEvent.click(screen.getByTestId("thread-controls"));
    const popover = await screen.findByTestId("thread-controls-popover");
    fireEvent.click(popover.querySelector(`[data-testid="thread-controls-effort"] [data-value="${value}"]`) as HTMLElement);
  }
  const effortFace = () => screen.getByTestId("thread-controls").querySelector('[data-slot="face-effort"]')?.textContent;

  it("while busy: thread.set-effort at once, the picker shows the new effort and says it waits for the turn; the turn's end clears it", async () => {
    // The daemon takes the effort and holds it for after the turn.
    daemon.handlers.set("thread.set-effort", (inv) => {
      put({ effort: inv.args.effort ?? "", effortPending: true });
      return { message: "", resultJson: "" };
    });
    const { rerender } = render(<ThreadComposer threadId="s-r1" pending={[]} busy />);
    await pick("low");
    await waitFor(() => {
      expect(invocationsOf("thread.set-effort").map((i) => i.args)).toEqual([{ id: "s-r1", effort: "low" }]);
    });
    expect(effortFace()).toBe(choiceLabel(EFFORT_CHOICES, "low"));
    expect(screen.getByTestId("thread-effort-pending").textContent).toBe(`Effort changes to ${choiceLabel(EFFORT_CHOICES, "low")} after this turn`);
    // The turn ends; the daemon restarts Claude with it.
    act(() => {
      put({ effortPending: false });
    });
    rerender(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(screen.queryByTestId("thread-effort-pending")).toBeNull();
  });

  it("when idle it applies at once: no line about the turn", async () => {
    daemon.handlers.set("thread.set-effort", (inv) => {
      put({ effort: inv.args.effort ?? "" });
      return { message: "", resultJson: "" };
    });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    await pick("low");
    await waitFor(() => {
      expect(invocationsOf("thread.set-effort").map((i) => i.args)).toEqual([{ id: "s-r1", effort: "low" }]);
    });
    expect(effortFace()).toBe(choiceLabel(EFFORT_CHOICES, "low"));
    expect(screen.queryByTestId("thread-effort-pending")).toBeNull();
  });

  it("the restart under way while idle says so", () => {
    put({ effort: "high", effortPending: true });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(screen.getByTestId("thread-effort-pending").textContent).toBe("Switching to High effort…");
  });
});

describe("the API-retry line", () => {
  const NOW = new Date(2026, 9, 20, 15, 0, 0).getTime();
  const retry = (inSeconds: number, o: Partial<NonNullable<ThreadView["retry"]>> = {}) => ({ attempt: 3, maxRetries: 10, retryAtMs: NOW + inSeconds * 1000, errorStatus: 429, error: "rate_limit", ...o });
  const note = () => screen.queryByTestId("thread-retry");

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
  });

  it("a rate-limit retry shows in the card, above the prompt, while the thread works; the next frame clears it", () => {
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(note()).toBeNull();
    act(() => {
      put({ retry: retry(20), status: "busy" });
    });
    expect(note()?.textContent).toBe("Rate limited · retrying in 20s (attempt 3 of 10)");
    // In the card, before the prompt.
    const card = screen.getByTestId("thread-composer");
    expect(card.contains(note())).toBe(true);
    expect((note() as HTMLElement).compareDocumentPosition(editor()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    act(() => {
      put({ retry: null });
    });
    expect(note()).toBeNull();
  });

  it("counts down on the composer's own clock and turns into retrying now", () => {
    put({ retry: retry(5, { attempt: 1, errorStatus: 529, error: "overloaded" }) });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy />);
    expect(note()?.textContent).toBe("API overloaded · retrying in 5s (attempt 1 of 10)");
    act(() => {
      vi.advanceTimersByTime(3_000);
    });
    expect(note()?.textContent).toBe("API overloaded · retrying in 2s (attempt 1 of 10)");
    act(() => {
      vi.advanceTimersByTime(4_000);
    });
    expect(note()?.textContent).toBe("API overloaded · retrying now (attempt 1 of 10)");
  });
});

describe("a message the daemon refuses", () => {
  it("shows the daemon's text under the composer and keeps the message; a message it takes goes and clears it", async () => {
    daemon.handlers.set("thread.send", (inv) => {
      if (inv.args.text?.startsWith("/clear ")) throw refuse("Start a new thread instead of clearing this one.");
      return { message: "", resultJson: "" };
    });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    act(() => {
      updateDraft(KEY, { text: "/clear please" });
    });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect((await screen.findByTestId("thread-composer-error")).textContent).toBe("Start a new thread instead of clearing this one.");
    expect(screen.getByTestId("thread-composer-error").getAttribute("role")).toBe("alert");
    expect(draftText()).toBe("/clear please");
    expect(invocationsOf("thread.send").map((i) => i.args.text)).toEqual(["/clear please"]);
    // (Typing clears it too: the editor's onChange, e2e/thread-slash-commands.spec.ts.)
    act(() => {
      updateDraft(KEY, { text: "/clearly fine" });
    });
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(invocationsOf("thread.send").map((i) => i.args.text)).toEqual(["/clear please", "/clearly fine"]);
    });
    await waitFor(() => {
      expect(screen.queryByTestId("thread-composer-error")).toBeNull();
    });
    expect(draftText()).toBe("");
  });
});

describe("sending", () => {
  it.each([false, true])("acknowledges once through attachment staging and waits 140ms for progress (reduced %s)", (reduced) => {
    vi.useFakeTimers();
    updateDraft(KEY, { text: "Look at this" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    const send = screen.getByTestId("thread-send");
    const arrow = send.querySelector("svg");
    const animate = vi.fn();
    Object.defineProperty(arrow, "animate", { value: animate });
    vi.stubGlobal("matchMedia", () => ({ matches: reduced }));
    act(() => {
      updateDraft(KEY, { phase: "attaching" });
    });
    expect(editor().getAttribute("contenteditable")).toBe("false");
    expect(send).toHaveProperty("disabled", true);
    expect(send.getAttribute("aria-label")).toBe("Attaching files…");
    expect(send.getAttribute("aria-busy")).toBe("true");
    act(() => {
      vi.advanceTimersByTime(100);
      updateDraft(KEY, { phase: "starting" });
    });
    expect(send.getAttribute("aria-label")).toBe("Sending…");
    act(() => {
      vi.advanceTimersByTime(39);
    });
    expect(send.querySelector("svg")).toBe(arrow);
    expect(animate).toHaveBeenCalledTimes(reduced ? 0 : 1);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(send.querySelector("svg")).not.toBe(arrow);
    act(() => {
      updateDraft(KEY, { phase: "idle" });
    });
    expect(send.getAttribute("aria-busy")).toBe("false");
    expect(send.querySelector(".lucide-arrow-up")).not.toBeNull();
  });

  it("a quick send cancels its loader, even if another send is already under way when it would show", () => {
    vi.useFakeTimers();
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    const send = screen.getByTestId("thread-send");
    const arrow = send.querySelector("svg");
    act(() => {
      updateDraft(KEY, { phase: "starting" });
    });
    act(() => {
      vi.advanceTimersByTime(50);
      updateDraft(KEY, { phase: "idle" });
    });
    act(() => {
      updateDraft(KEY, { phase: "starting" });
    });
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(send.querySelector("svg")).toBe(arrow);
  });

  it("a message while Claude works goes through thread.send like any (the timeline shows it as a steer)", async () => {
    render(<ThreadComposer threadId="s-r1" pending={[]} busy />);
    act(() => {
      updateDraft(KEY, { text: "Also say hi when you are done" });
    });
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(invocationsOf("thread.send").map((i) => i.args)).toEqual([{ id: "s-r1", text: "Also say hi when you are done" }]);
    });
    expect(draftText()).toBe("");
  });

  it("a follow-up takes a PDF: a tile and a chip with its pages, sent as [PDF: name; ref=staged path]", async () => {
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(screen.getByTestId("thread-attach").getAttribute("aria-label")).toBe("Attach images or PDFs");
    act(() => {
      updateDraft(KEY, { text: "Check " });
    });
    const pdf = new File([new Uint8Array(1200)], "spec.pdf", { type: "application/pdf" });
    fireEvent.change(screen.getByTestId("thread-file-input"), { target: { files: [pdf] } });
    await waitFor(() => {
      expect(screen.getByTestId("attachment").getAttribute("data-pages")).toBe("3");
    });
    expect(screen.getByTestId("prompt-chip").getAttribute("aria-label")).toBe("PDF attachment, spec.pdf, 3 pages");
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(invocationsOf("thread.send").map((i) => i.args.text)).toEqual(["Check [PDF: spec.pdf; ref=/att/0123-3p.pdf]"]);
    });
  });
});

describe("a thread whose transcript Claude Code deleted", () => {
  it("the note in place of the cold-cache line, even with the cache expired; the prompt disabled, nothing to attach or send", () => {
    put({ transcriptMissing: true, state: "disconnected", contextTokens: 25_700, contextRereadUsd: 0.26, cacheExpiresAtMs: Date.now() - 60_000 });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(screen.getByTestId("thread-transcript-note")).toBeTruthy();
    expect(screen.queryByTestId("thread-cold-cache")).toBeNull();
    expect(editor().getAttribute("aria-disabled")).toBe("true");
    expect(editor().getAttribute("aria-placeholder")).toBe("Transcript deleted");
    expect(screen.getByTestId("thread-send")).toHaveProperty("disabled", true);
    expect(screen.getByTestId("thread-attach")).toHaveProperty("disabled", true);
  });
});

describe("a quote no draft has", () => {
  it("a draft token whose body no draft holds (copied from a composer that sent it): the error under the composer, nothing sent", async () => {
    updateDraft(KEY, { text: "[Assistant quote](cf-cite://c0123456789ab)" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    // The prompt draws it as a chip with nothing to quote.
    await waitFor(() => {
      expect(screen.getByTestId("composer-input").querySelector('[data-testid="prompt-tag"][data-tag-kind="cite"]')?.textContent).toBe("Quote");
    });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect((await screen.findByTestId("thread-composer-error")).textContent).toBe("Nothing to send: the quote is no longer in any draft.");
    expect(invocationsOf("thread.send")).toEqual([]);
  });
});

describe("onSent", () => {
  it("is called with the message once a send went through, and not for a refused one", async () => {
    const onSent = vi.fn();
    updateDraft(KEY, { text: "first" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} onSent={onSent} />);
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => {
      expect(onSent).toHaveBeenCalledTimes(1);
    });
    expect(onSent.mock.calls[0]).toEqual([expect.objectContaining({ text: "first", attachments: [] })]);
    expect(draftText()).toBe("");

    daemon.handlers.set("thread.send", () => {
      throw refuse("The thread is gone.");
    });
    act(() => {
      updateDraft(KEY, { text: "second" });
    });
    fireEvent.click(screen.getByTestId("thread-send"));
    expect((await screen.findByTestId("thread-composer-error")).textContent).toBe("The thread is gone.");
    expect(onSent).toHaveBeenCalledTimes(1);
  });
});

describe("onEdit", () => {
  it("is called for what the user changes, not for a draft that is restored, set, sent or already there", async () => {
    const onEdit = vi.fn();
    updateDraft(KEY, { text: "was there" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} onEdit={onEdit} />);
    act(() => { updateDraft(KEY, { text: "from the prompt history" }); });
    expect(editor().textContent).toBe("from the prompt history");
    expect(onEdit).not.toHaveBeenCalled();
    act(() => { (editor() as unknown as { editor: { commands: { insertContent: (s: string) => boolean } } }).editor.commands.insertContent("!"); });
    expect(onEdit.mock.calls).toEqual([["from the prompt history!"]]);
    fireEvent.click(screen.getByTestId("thread-send"));
    await waitFor(() => { expect(draftText()).toBe(""); });
    expect(editor().textContent).toBe("");
    expect(onEdit).toHaveBeenCalledTimes(1);
  });
});

describe("two composers of one thread (the pane and the Needs you popup's inline thread)", () => {
  it("closing the second hands citations back to the first", async () => {
    const { insertCite } = await import("@/stores/cite");
    const { rerender } = render(
      <>
        <ThreadComposer threadId="s-r1" pending={[]} busy={false} />
        <ThreadComposer threadId="s-r1" pending={[]} busy={false} focusRequests={false} />
      </>,
    );
    rerender(
      <>
        <ThreadComposer threadId="s-r1" pending={[]} busy={false} />
      </>,
    );
    let ok = false;
    act(() => {
      ok = insertCite(KEY, "c0123456789ab");
    });
    expect(ok).toBe(true);
    await waitFor(() => {
      expect(draftText()).toContain("cf-cite://c0123456789ab");
    });
  });
});

describe("Tab between the composer's stops", () => {
  const ids = () => [document.activeElement?.getAttribute("data-testid")];
  /** One Tab (or Shift+Tab) on what has focus; whether the composer took it. */
  function tab(shift = false): boolean {
    return !fireEvent.keyDown(document.activeElement as HTMLElement, { key: "Tab", shiftKey: shift });
  }

  it("Tab visits attach, the area picker, the model pill and send, then Shift+Tab walks back", () => {
    updateDraft(KEY, { text: "hello" });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    editor().focus();
    expect(ids()).toEqual(["composer-input"]);
    const stops = ["thread-attach", "cite-area", "thread-controls", "thread-send"];
    const seen: (string | null | undefined)[] = [];
    for (let i = 0; i < stops.length; i++) {
      expect(tab()).toBe(true);
      seen.push(...ids());
    }
    expect(seen).toEqual(stops);
    // Past the last stop Tab is the browser's.
    expect(tab()).toBe(false);
    for (let i = 0; i < stops.length; i++) expect(tab(true)).toBe(true);
    expect(ids()).toEqual(["composer-input"]);
  });

  it("skips a disabled Send, and Interrupt is a stop while Claude works", () => {
    render(<ThreadComposer threadId="s-r1" pending={[]} busy />);
    screen.getByTestId("thread-controls").focus();
    expect(tab()).toBe(true);
    expect(ids()).toEqual(["thread-interrupt"]);
    expect(screen.getByTestId("thread-send").hasAttribute("disabled")).toBe(true);
    expect(tab()).toBe(false);
  });

  it("a read-only prompt is not a stop", () => {
    put({ transcriptMissing: true });
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    expect(editor().getAttribute("aria-disabled")).toBe("true");
    // Attach is off too: Shift+Tab from the pill has nowhere to go.
    screen.getByTestId("thread-controls").focus();
    expect(tab(true)).toBe(false);
    expect(ids()).toEqual(["thread-controls"]);
  });

  it("a Tab something before it took (an open completion card) moves nothing", () => {
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    editor().focus();
    const e = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    e.preventDefault();
    editor().dispatchEvent(e);
    expect(ids()).toEqual(["composer-input"]);
  });
});

describe("a docked permission prompt", () => {
  const base = { parentToolUseId: "", createdAtMs: 1, updatedAtMs: 1, streaming: false, ordinal: 1 };
  const request = { requestId: "req-push", toolName: "Bash", displayName: "Bash", title: "", description: "", toolUseId: "tu", agentId: "", blockedPath: "", decisionReason: "", inputJson: JSON.stringify({ command: "git push --force" }), suggestionsJson: "", state: "pending", decision: "", message: "", answers: {} };
  const pending = [{ requestId: "req-push", itemId: "perm", question: false, toolName: "Bash", summary: "Bash git push --force" }];
  function mountDocked() {
    const item = { ...base, id: "perm", kind: "permission" as const, request };
    useThreadStore.setState({ logs: { "s-r1": { seq: 1, byId: { perm: item }, order: ["perm"], pending, mcp: null, commands: [], agents: [] } }, synced: { "s-r1": true } } as never);
    render(
      <ThreadContext.Provider value={{ threadId: "s-r1", cwd: "/w" }}>
        <ThreadComposer threadId="s-r1" pending={pending} busy={false} />
      </ThreadContext.Provider>,
    );
  }

  it("an empty editor's 1 is the editor's: not prevented, nothing answered", () => {
    mountDocked();
    // jsdom has no isContentEditable; the card's capture handler reads it.
    Object.defineProperty(editor(), "isContentEditable", { value: true });
    editor().focus();
    expect(fireEvent.keyDown(editor(), { key: "1" })).toBe(true);
    expect(invocationsOf("thread.respond")).toEqual([]);
    expect(screen.getByTestId("thread-permission")).toBeTruthy();
  });

  it("Shift+Tab from the editor focuses the prompt, where 1 allows", async () => {
    mountDocked();
    editor().focus();
    expect(fireEvent.keyDown(editor(), { key: "Tab", shiftKey: true })).toBe(false);
    const p = screen.getByTestId("thread-permission");
    expect(document.activeElement).toBe(p);
    fireEvent.keyDown(p, { key: "1" });
    await waitFor(() => {
      expect(invocationsOf("thread.respond").map((i) => i.args)).toEqual([{ id: "s-r1", request: "req-push", decision: "allow" }]);
    });
  });
});

describe("a request for the prompt (docs/notes/rename-flow.md)", () => {
  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => {
          r();
        })));

  it.each([
    { name: "takes the keyboard from the field that had it", renaming: null, toPrompt: true },
    { name: "leaves it in a sidebar rename's field, even one that had it before the request", renaming: "s-9", toPrompt: false },
  ])("$name", async ({ renaming, toPrompt }) => {
    const field = document.createElement("input");
    document.body.append(field);
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    await frame();
    field.focus();
    act(() => {
      useUiStore.setState((s) => ({ renamingThreadId: renaming, promptFocusSeq: s.promptFocusSeq + 1 }));
    });
    await frame();
    expect(editor().contains(document.activeElement)).toBe(toPrompt);
    expect(document.activeElement === field).toBe(!toPrompt);
    field.remove();
    useUiStore.setState({ renamingThreadId: null });
  });
});

describe("a request that its composer mounts late for (the thread opened to type in, under load)", () => {
  const frame = () => act(() => new Promise<void>((r) => requestAnimationFrame(() => {
          r();
        })));

  it.each([
    { name: "takes the keyboard when the user stayed where they were", move: false, toPrompt: true },
    { name: "leaves it where the user went in between, even back to where it was", move: true, toPrompt: false },
  ])("$name", async ({ move, toPrompt }) => {
    const list = document.createElement("div");
    list.tabIndex = 0;
    const header = document.createElement("button");
    document.body.append(list, header);
    list.focus();
    act(() => {
      useUiStore.setState((s) => ({ promptFocusSeq: s.promptFocusSeq + 1 }));
    });
    if (move) {
      fireEvent.pointerDown(header);
      header.focus();
      list.focus();
    }
    render(<ThreadComposer threadId="s-r1" pending={[]} busy={false} />);
    await frame();
    expect(editor().contains(document.activeElement)).toBe(toPrompt);
    expect(document.activeElement === list).toBe(!toPrompt);
    list.remove();
    header.remove();
  });
});
