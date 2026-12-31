import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CONFIRM_ARM_MS } from "@/lib/useArmed";
import type { PrThreadIntent } from "@/stores/prThreadDialog";

const services = vi.hoisted(() => ({ start: vi.fn() }));
vi.mock("@/stores/prThreads", () => ({ startPrThread: services.start }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
const { PrThreadDialog } = await import("./ThreadDialog");
const { closeAsked } = await import("@/stores/askedDialog");
const { openPrThreadDialog, prQuestion, usePrThreadDialogStore } = await import("@/stores/prThreadDialog");
const { invocationsOf, resetDaemon } = await import("@/test/daemonFakes");

const pr = { slug: "org/repo", number: 2 };
const ask = { caller: "Preview", pr, operation: "ask" } as const;
const asked = { id: "d1", window: "w1" };
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  resetDaemon();
});
afterEach(() => {
  cleanup();
  act(() => { usePrThreadDialogStore.setState({ intent: null, thread: null, asked: null, questions: {} }); });
  vi.useRealTimers();
});

/** The dialog as a page's ask opens it, for the page's thread. */
function mount(intent: PrThreadIntent, thread: string | null = null) {
  act(() => { openPrThreadDialog(intent, thread, asked); });
  render(<PrThreadDialog />);
  const arm = () => { act(() => { vi.advanceTimersByTime(CONFIRM_ARM_MS + 10); }); };
  function submit(label: string) {
    fireEvent.click(screen.getByRole("button", { name: label }));
  }
  return { arm, submit };
}

/** The run that answers the ask, in the context of the page's thread. */
const answering = (thread = ""): unknown => expect.objectContaining({ asked, ctx: expect.objectContaining({ activeThreadId: thread }) as unknown });
const isOpen = () => usePrThreadDialogStore.getState().intent !== null;
const declines = () => invocationsOf("dialog.answered").filter(a => a.args.answer === "declined").length;

it("sends the user's own question once, as the ask's answer, and closes", async () => {
  services.start.mockResolvedValue("new-thread");
  const { arm, submit } = mount(ask, "s-page");
  expect(document.activeElement?.tagName).toBe("TEXTAREA");
  submit("Ask in new thread");
  arm();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  Is this tested? " } });
  await act(async () => {
    submit("Ask in new thread");
    await Promise.resolve();
  });
  expect(services.start).toHaveBeenCalledExactlyOnceWith("ask", pr, "Is this tested?", answering("s-page"));
  expect(isOpen()).toBe(false);
  expect(declines()).toBe(0);
});

// A refusal, such as the daemon's when the page that asked went, leaves the question and says why,
// so that the user can copy it.
it("keeps the question after a refused start, with why", async () => {
  services.start.mockImplementationOnce((_kind: string, _pr: unknown, _text: string, run: { onError?: (m: string) => void }) => {
    run.onError?.("the page that asked has gone or changed before the user answered, so nothing ran");
    return Promise.resolve(null);
  }).mockResolvedValueOnce("new-thread");
  const { arm, submit } = mount(ask);
  arm();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Why this change?" } });
  await act(async () => { submit("Ask in new thread"); await Promise.resolve(); });
  expect(screen.getByRole("alert").textContent).toContain("the page that asked has gone or changed");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Why this change?");
  expect(isOpen()).toBe(true);
});

// The question outlives its dialog, as a review's or a comment's draft does: the page that asked
// went, or the user cancelled, and the next open for that pull request has it, until a thread
// starts with it.
it("keeps the question the user typed for the pull request's next open when its page goes", async () => {
  services.start.mockResolvedValue("new-thread");
  mount(ask).arm();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Is the cache cold?" } });
  act(() => { closeAsked({ id: asked.id, window: asked.window, said: "Preview closed, so its question closed." }); });
  expect(isOpen()).toBe(false);
  cleanup();
  mount(ask);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Is the cache cold?");
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  cleanup();
  const { arm, submit } = mount(ask);
  arm();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox").value).toBe("Is the cache cold?");
  await act(async () => { submit("Ask in new thread"); await Promise.resolve(); });
  expect(services.start).toHaveBeenCalledExactlyOnceWith("ask", pr, "Is the cache cold?", answering());
  expect(prQuestion(usePrThreadDialogStore.getState(), pr)).toBe("");
});

// The user's Cancel is the ask's declined; the daemon's dialog.close, for a caller that went, is not.
it("declines on Cancel, and closes quietly when the caller went", async () => {
  mount(ask);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(isOpen()).toBe(false);
  expect(declines()).toBe(1);
  cleanup();
  mount(ask);
  act(() => { closeAsked({ id: asked.id, window: asked.window }); });
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(isOpen()).toBe(false);
  expect(declines()).toBe(1);
});
