import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CONFIRM_ARM_MS } from "@/components/confirm/useArmed";
import type { PrThreadIntent } from "@/stores/prThreadDialog";

const services = vi.hoisted(() => {
  const fresh = { kind: "new", threadId: null, clones: "" };
  // A fix goes to a new thread, listed after the other thread that links the pull request.
  const tasks: { default: object; targets: object[] } = { default: fresh, targets: [{ kind: "other", threadId: "old", name: "Fix resize race" }, fresh] };
  return {
    start: vi.fn(), link: vi.fn(), task: vi.fn(), ids: ["old", "new"], asked: [] as (string | null)[],
    review: { state: "current", thread: { id: "old", name: "Current review" },
      default: { kind: "open", threadId: "old", name: "Current review" },
      targets: [{ kind: "open", threadId: "old", name: "Current review" }, fresh] },
    tasks,
    /** False: the daemon has not answered for the dialog's thread yet. */
    answered: true,
  };
});
vi.mock("@/stores/prThreads", () => ({ startPrThread: services.start }));
vi.mock("@/stores/prPanel", () => ({ linkPullRequestToThread: services.link }));
vi.mock("@/stores/prTasks", () => ({ runPrTask: services.task }));
vi.mock("@/api/command", async (orig) => ({ ...(await orig<typeof import("@/api/command")>()), ...(await import("@/test/daemonFakes")).commandFakes }));
vi.mock("@/api/events", async (orig) => ({ ...(await orig<typeof import("@/api/events")>()), currentClientId: () => "w1" }));
vi.mock("@/stores/gh", () => ({ pullRequestDetailResource: {}, pullRequestKey: () => "org/repo#2", usePullRequestDetail: () => ({ pullRequest: { headSha: "abc", state: "open", author: "kai" }, viewerCanUpdate: true }), useViewerLogin: () => "aria" }));
vi.mock("@/stores/resource", () => ({ useResource: () => ({ data: {} }) }));
vi.mock("@/lib/pr/useTaskRouting", () => ({
  useTaskRouting: (_pr: unknown, thread: string | null, exact: boolean) => {
    services.asked.push(thread);
    if (!exact) throw new Error("the dialog chooses from its own thread's answer only");
    return services.answered ? { review: services.review, tasks: services.tasks } : null;
  },
}));
vi.mock("@/lib/pr/useReadiness", () => ({ useReadiness: () => ({ rows: [{ task: "review" }, { task: "checks" }] }) }));
vi.mock("@/lib/pr/useSpaceThreads", () => ({
  useSpaceThreads: () => services.ids, links: (_: unknown, id: string) => id === "old",
}));
vi.mock("@/stores/threads", async (orig) => {
  const state = { ...(await orig<typeof import("@/stores/threads")>()).useThreadsStore.getState(), byId: { old: { name: "Linked" }, new: { name: "Another" } } };
  return { ...(await orig<typeof import("@/stores/threads")>()), useThreadsStore: Object.assign((select: (s: unknown) => unknown) => select(state), { getState: () => state, subscribe: () => () => {} }) };
});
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

it("requires a destination, and keeps the dialog open to try again when the run fails", async () => {
  services.link.mockResolvedValueOnce(false);
  const { arm, submit } = mount({ ...ask, operation: "link" });
  expect(screen.getByRole<HTMLInputElement>("radio", { name: /Linked/ }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link thread" }).disabled).toBe(true);
  fireEvent.click(screen.getByRole("radio", { name: "Another" }));
  arm();
  await act(async () => { submit("Link thread"); await Promise.resolve(); });
  expect(services.link).toHaveBeenCalledOnce();
  expect(isOpen()).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Link thread" }).disabled).toBe(false);
});

it("links only the chosen thread, as the ask's answer, and keeps agent commands out of a manual link", async () => {
  services.link.mockResolvedValue(true);
  const { arm, submit } = mount({ ...ask, operation: "link" });
  fireEvent.click(screen.getByRole("radio", { name: "Another" }));
  arm();
  await act(async () => { submit("Link thread"); await Promise.resolve(); });
  expect(services.link).toHaveBeenCalledExactlyOnceWith("new", pr, answering());
  expect(services.task).not.toHaveBeenCalled();
  expect(services.start).not.toHaveBeenCalled();
  expect(isOpen()).toBe(false);
});

// The daemon answers with the review thread that this head has (opened), and sends nothing.
it("opens a review on the current head by the task with no place named", async () => {
  services.task.mockResolvedValue("old");
  const { arm, submit } = mount({ ...ask, operation: "task", kind: "review" });
  arm();
  await act(async () => { submit("Open thread"); await Promise.resolve(); });
  expect(services.task).toHaveBeenCalledExactlyOnceWith(pr, "review", null, answering());
});

it("asks where a task goes for the caller's thread, and for none from a page of none", () => {
  services.asked.length = 0;
  mount({ ...ask, operation: "task", kind: "review" }, "s-page");
  expect(new Set(services.asked)).toEqual(new Set(["s-page"]));
  cleanup();
  services.asked.length = 0;
  mount({ ...ask, operation: "task", kind: "review" });
  expect(new Set(services.asked)).toEqual(new Set([null]));
});

it("opens a task with the place chosen that pr.get's work names, where the page's button says it goes", async () => {
  services.task.mockResolvedValue("new-id");
  const { arm, submit } = mount({ ...ask, operation: "task", kind: "checks" }, "s-page");
  // Listed second, chosen: the daemon sends it to a new thread when nobody picks.
  expect(screen.getAllByRole("radio").map(r => r.closest("label")?.textContent)).toEqual(["In Fix resize race", "In a new thread"]);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In a new thread" }).checked).toBe(true);
  arm();
  await act(async () => { submit("Start thread"); await Promise.resolve(); });
  expect(services.task).toHaveBeenCalledExactlyOnceWith(pr, "checks", { kind: "new", threadId: null, clones: "" }, answering("s-page"));
});

it("chooses the place once the daemon answers for the caller's thread, and not again", () => {
  services.answered = false;
  const ui = render(<></>);
  act(() => { openPrThreadDialog({ ...ask, operation: "task", kind: "checks" }, "s-page", asked); });
  ui.rerender(<PrThreadDialog />);
  expect(screen.queryByRole("radio")).toBeNull();
  services.answered = true;
  ui.rerender(<PrThreadDialog />);
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In a new thread" }).checked).toBe(true);
  // The place went (the daemon now sends to the other thread): nothing is chosen, not the new place.
  const tasks = services.tasks;
  services.tasks = { default: { kind: "other", threadId: "old", name: "Fix resize race" }, targets: [{ kind: "other", threadId: "old", name: "Fix resize race" }] };
  ui.rerender(<PrThreadDialog />);
  services.tasks = tasks;
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "In Fix resize race" }).checked).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send task" }).disabled).toBe(true);
});

it("sends a new review only after explicitly choosing it", async () => {
  services.task.mockResolvedValue("new-id");
  const { arm, submit } = mount({ ...ask, operation: "task", kind: "review" });
  fireEvent.click(screen.getByRole("radio", { name: "New thread" }));
  arm();
  await act(async () => { submit("Start thread"); await Promise.resolve(); });
  expect(services.task).toHaveBeenCalledExactlyOnceWith(pr, "review", services.review.targets[1], answering());
});

// The user's Cancel is the ask's declined; the daemon's dialog.close, for a caller that went, is not.
it("declines on Cancel, and closes quietly when the caller went", async () => {
  mount({ ...ask, operation: "link" });
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(isOpen()).toBe(false);
  expect(declines()).toBe(1);
  cleanup();
  mount({ ...ask, operation: "link" });
  act(() => { closeAsked({ id: asked.id, window: asked.window }); });
  await act(async () => { await vi.runAllTimersAsync(); });
  expect(isOpen()).toBe(false);
  expect(declines()).toBe(1);
});
