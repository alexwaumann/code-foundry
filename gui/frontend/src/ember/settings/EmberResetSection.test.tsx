import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { EmberResetResult, EmberResetReview } from "@/ember/api/emberReset";
import { EmberResetSection } from "./EmberResetSection";

const api = vi.hoisted(() => ({
  reviewEmberReset: vi.fn<() => Promise<EmberResetReview>>(),
  resetEmber: vi.fn<(review: EmberResetReview, confirmation: string) => Promise<EmberResetResult>>(),
}));
const navigation = vi.hoisted(() => ({ openEmber: vi.fn(), openEmberBoard: vi.fn(), openThread: vi.fn(), closeSettings: vi.fn() }));
const notices = vi.hoisted(() => ({ notify: vi.fn() }));
vi.mock("@/ember/api/emberReset", () => api);
vi.mock("@/lib/notify", () => notices);
vi.mock("@/ember/stores/emberPanel", () => navigation);
vi.mock("@/stores/openThread", () => navigation);
vi.mock("@/stores/views", () => ({ ...navigation, useViewsStore: { getState: () => ({ settingsOpen: true }) } }));

const review: EmberResetReview = {
  token: "review-token", threadId: "old", enabled: true, memories: 18, requests: 12, tasks: 24,
  followUps: 6, questions: 1, timers: 0, proposals: 3, messages: 39, earlierChats: 2, blockers: [],
};
const result: EmberResetResult = { threadId: "fresh", enabled: true, resetId: "reset-id" };
const blocker = { title: "Check the release build", detail: "Code Foundry · Running tests", threadId: "worker" };

/** The toast that says the reset is done, and its Open Ember. */
function announced() {
  expect(notices.notify).toHaveBeenCalledOnce();
  return notices.notify.mock.calls[0]?.[0] as { level: string; title: string; description?: string; action?: { label: string; onClick: () => void } };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function open() {
  render(<EmberResetSection section={{ id: "reset", title: "Reset Ember", description: "Erase private data." }} />);
  expect(api.reviewEmberReset).not.toHaveBeenCalled();
  click("Review reset…");
}

const input = () => screen.getByRole<HTMLInputElement>("textbox", { name: /Type RESET to confirm/ });
const confirm = () => screen.getByRole<HTMLButtonElement>("button", { name: "Reset Ember" });
const type = (value: string) => { fireEvent.change(input(), { target: { value } }); };

async function submit() {
  await screen.findByRole("dialog", { name: "Reset Ember?" });
  type("RESET");
  fireEvent.click(confirm());
}

beforeEach(() => {
  api.reviewEmberReset.mockResolvedValue(review);
  api.resetEmber.mockResolvedValue(result);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("Reset Ember", () => {
  it("reviews the actual counts, leaving zeros out, and the permanent loss of the chat before accepting only the exact phrase", async () => {
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    const rows = [...dialog.querySelectorAll("li")].map((li) => li.textContent);
    expect(rows).toEqual([
      "Memories18", "Requests12", "Tasks24", "Follow-ups6", "Open questions1", "Proposals3", "Messages in your chat39And 2 chats that earlier resets kept. No copy is kept.",
    ]);
    for (const text of ["Ember forgets everything, and your chat with Ember is deleted. This cannot be undone:", "Threads and files are not touched."])
      expect(dialog.textContent).toContain(text);
    expect(dialog.textContent).not.toContain("Timers");
    expect(document.activeElement).toBe(input());
    expect(screen.getByRole("textbox", { description: /Memories18.*Messages in your chat39.*not touched/ })).toBe(input());
    for (const value of ["", "Reset", "reset", "RESE", "RESET ", " RESET", "RESET!", "RESET", "RESETS"]) {
      type(value);
      expect(confirm().disabled).toBe(value !== "RESET");
    }
    fireEvent.click(confirm());
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("names the chats that earlier resets kept, also with no chat now, since the reset deletes them", async () => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, messages: 0, earlierChats: 1 });
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect(dialog.textContent).toContain("Chats kept by earlier resets1No copy is kept.");
    expect(dialog.textContent).not.toContain("Messages in your chat");
  });

  it("says in the question that the chat is deleted, also when the list has no row for it", async () => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, requests: 0, followUps: 0, questions: 0, proposals: 0, messages: 0, earlierChats: 0 });
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect([...dialog.querySelectorAll("li")].map((li) => li.textContent)).toEqual(["Memories18", "Tasks24"]);
    expect(dialog.textContent).toContain("Ember forgets everything, and your chat with Ember is deleted.");
  });

  it("resets on ⌘Enter once the phrase is typed, never on plain Enter, with no × and no icon in a button", async () => {
    // A reset that never finishes: one that did would announce itself in the next test.
    api.resetEmber.mockReturnValueOnce(new Promise(() => undefined));
    open();
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect(screen.queryByRole("button", { name: /close/i })).toBeNull();
    expect(dialog.querySelectorAll("button svg")).toHaveLength(0);
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    expect(api.resetEmber).not.toHaveBeenCalled();
    type("RESET");
    fireEvent.keyDown(input(), { key: "Enter" });
    expect(api.resetEmber).not.toHaveBeenCalled();
    fireEvent.keyDown(input(), { key: "Enter", metaKey: true });
    expect(api.resetEmber).toHaveBeenCalledExactlyOnceWith(review, "RESET");
  });

  it.each(["Cancel", "Escape"])("discards a typed confirmation on %s and restores focus without changing anything", async (how) => {
    open();
    await screen.findByRole("textbox");
    type("RESET");
    if (how === "Escape") fireEvent.keyDown(input(), { key: "Escape" });
    else click(how);
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole("button", { name: "Review reset…" })); });
    click("Review reset…");
    await screen.findByRole("textbox");
    expect(api.reviewEmberReset).toHaveBeenCalledTimes(2);
    expect(input().value).toBe("");
    expect(confirm().disabled).toBe(true);
    expect(api.resetEmber).not.toHaveBeenCalled();
    expect(navigation.closeSettings).not.toHaveBeenCalled();
  });

  it("opens whole once the review is in, and a second press while it reads asks nothing more", async () => {
    const pending = deferred<EmberResetReview>();
    api.reviewEmberReset.mockReturnValueOnce(pending.promise);
    open();
    expect(screen.queryByRole("dialog")).toBeNull();
    click("Review reset…");
    expect(api.reviewEmberReset).toHaveBeenCalledOnce();
    await act(async () => { pending.resolve(review); await pending.promise; });
    expect(screen.getByRole("dialog", { name: "Reset Ember?" })).toBeTruthy();
  });

  it("ignores a review asked again that finishes after Cancel", async () => {
    const stale = deferred<EmberResetReview>();
    api.reviewEmberReset.mockRejectedValueOnce(new Error("Daemon unavailable")).mockReturnValueOnce(stale.promise);
    open();
    await screen.findByRole("alert");
    click("Review again");
    click("Cancel");
    await act(async () => { stale.resolve(review); await stale.promise; });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it.each([
    ["worker", "View task"],
    ["", "View board"],
    ["old", "View board"],
  ])("shows active work with no path to reset and navigates via %s", async (threadId, button) => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, blockers: [{ ...blocker, threadId }] });
    open();
    const dialog = await screen.findByRole("dialog", { name: "Ember is still working" });
    expect(screen.getByTestId("ember-flame")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /close/i })).toBeNull();
    expect(dialog.querySelectorAll("button svg")).toHaveLength(0);
    expect(dialog.textContent).toContain(blocker.title);
    expect(dialog.textContent).toContain(blocker.detail);
    expect(dialog.textContent).toContain("Nothing has been deleted");
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset Ember" })).toBeNull();
    click(button);
    expect(navigation.closeSettings).toHaveBeenCalledOnce();
    if (button === "View task") {
      expect(navigation.openThread).toHaveBeenCalledWith("worker");
      expect(navigation.openEmber).not.toHaveBeenCalled();
    } else {
      expect(navigation.openEmber).toHaveBeenCalledWith("old");
      expect(navigation.openEmberBoard).toHaveBeenCalledOnce();
      expect(navigation.openThread).not.toHaveBeenCalled();
    }
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("lists each blocker and can open a specific worker even while Ember is off", async () => {
    api.reviewEmberReset.mockResolvedValueOnce({ ...review, enabled: false, blockers: [blocker, { ...blocker, title: "Update docs", threadId: "docs" }] });
    open();
    await screen.findByText(blocker.title);
    expect(screen.queryByRole("button", { name: "View board" })).toBeNull();
    click("View task Update docs");
    expect(navigation.openThread).toHaveBeenCalledWith("docs");
    expect(navigation.openEmber).not.toHaveBeenCalled();
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("starts once with the exact review, sleeps until the daemon finishes, then closes and says so with a way to the fresh chat", async () => {
    const pending = deferred<EmberResetResult>();
    api.resetEmber.mockReturnValueOnce(pending.promise);
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    expect(api.resetEmber).toHaveBeenCalledExactlyOnceWith(review, "RESET");
    expect(api.resetEmber.mock.calls[0]?.[0]).toBe(review);
    expect(screen.getByTestId("ember-flame").hasAttribute("data-asleep")).toBe(false);
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
    expect(screen.getByRole("status").textContent).toContain("Resetting Ember…");
    expect(screen.getByTestId("ember-flame").hasAttribute("data-asleep")).toBe(true);
    expect(screen.queryByRole("button")).toBeNull();
    expect(notices.notify).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(result); await pending.promise; });
    expect(screen.queryByRole("dialog")).toBeNull();
    const done = announced();
    expect(done).toMatchObject({ level: "success", title: "Ember has been reset", description: undefined, action: { label: "Open Ember" } });
    expect(navigation.closeSettings).not.toHaveBeenCalled();
    act(() => { done.action?.onClick(); });
    expect(navigation.closeSettings).toHaveBeenCalledOnce();
    expect(navigation.openEmber).toHaveBeenCalledWith("fresh");
  });

  it("plays all of Ember's motion with Reduce Motion on, and the done message leaves Settings open", async () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const pending = deferred<EmberResetResult>();
    api.resetEmber.mockReturnValueOnce(pending.promise);
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    const flame = screen.getByTestId("ember-flame");
    expect(flame.dataset.asleep).toBe("true");
    expect(flame.dataset.still).toBeUndefined();
    const fire = () => flame.querySelector('[data-part="fire"]')?.getAttribute("d");
    const before = fire();
    await act(async () => { await vi.advanceTimersByTimeAsync(500); });
    expect(fire()).not.toBe(before);
    await act(async () => { pending.resolve(result); await pending.promise; });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(announced().title).toBe("Ember has been reset");
    expect(navigation.closeSettings).not.toHaveBeenCalled();
    expect(navigation.openEmber).not.toHaveBeenCalled();
  });

  it("lets the flame finish falling asleep even when the daemon replies immediately", async () => {
    open();
    await screen.findByRole("textbox");
    vi.useFakeTimers();
    type("RESET");
    fireEvent.click(confirm());
    await act(async () => { await vi.advanceTimersByTimeAsync(800); });
    expect(screen.getByTestId("ember-flame").dataset.asleep).toBe("true");
    expect(notices.notify).not.toHaveBeenCalled();
    await act(async () => { await vi.advanceTimersByTimeAsync(300); });
    expect(announced().title).toBe("Ember has been reset");
  });

  it("resets while off without naming an empty chat, opening Ember or waking the flame", async () => {
    const off = { ...review, enabled: false, messages: 0, earlierChats: 0, threadId: "" };
    api.reviewEmberReset.mockResolvedValueOnce(off);
    api.resetEmber.mockResolvedValueOnce({ ...result, enabled: false, threadId: "" });
    open();
    await screen.findByText(/Ember stays off/);
    expect(screen.queryByText(/your chat|earlier resets|no copy/)).toBeNull();
    await submit();
    expect(api.resetEmber).toHaveBeenCalledExactlyOnceWith(off, "RESET");
    await waitFor(() => { expect(notices.notify).toHaveBeenCalled(); });
    expect(announced()).toMatchObject({ title: "Ember has been reset", description: "It stays off until you turn it on.", action: undefined });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(navigation.openEmber).not.toHaveBeenCalled();
  });

  it("lets the user review again after a failed read and shows new blockers", async () => {
    api.reviewEmberReset.mockRejectedValueOnce(new Error("Daemon unavailable")).mockResolvedValueOnce({ ...review, blockers: [blocker] });
    open();
    expect((await screen.findByRole("alert")).textContent).toContain("Daemon unavailable");
    click("Review again");
    await screen.findByText(blocker.title);
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(api.resetEmber).not.toHaveBeenCalled();
  });

  it("discards both the token and phrase after a failed reset and requires another deliberate confirmation", async () => {
    const latest = { ...review, token: "different", memories: 1 };
    // The second reset never finishes: one that did would announce itself in the next test.
    api.resetEmber.mockRejectedValueOnce(new Error("Ember’s data changed.")).mockReturnValueOnce(new Promise(() => undefined));
    api.reviewEmberReset.mockResolvedValueOnce(review).mockResolvedValueOnce(latest);
    open();
    await submit();
    expect((await screen.findByRole("alert")).textContent).toContain("Ember’s data changed.");
    expect(screen.queryByRole("textbox")).toBeNull();
    click("Review again");
    const dialog = await screen.findByRole("dialog", { name: "Reset Ember?" });
    expect(dialog.textContent).toContain("Memories1");
    expect(input().value).toBe("");
    expect(confirm().disabled).toBe(true);
    expect(api.resetEmber).toHaveBeenCalledOnce();
    await submit();
    expect(screen.getByRole("status").textContent).toContain("Resetting Ember…");
    expect(api.resetEmber.mock.calls[1]?.[0]).toBe(latest);
  });
});
